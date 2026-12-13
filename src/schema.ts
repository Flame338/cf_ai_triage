import { isFailureType, isHealthStatus, isKind } from "./boundaries";
import { CHAOS_ID_PREFIX, HEALTH_STATUSES, type Health } from "./chaos";
import { KINDS, type Document, type FailureType, type Kind } from "./seed";

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS documents (
	id           TEXT PRIMARY KEY,
	kind         TEXT NOT NULL CHECK (kind IN (${KINDS.map((k) => `'${k}'`).join(", ")})),
	failure_type TEXT,
	title        TEXT NOT NULL,
	body         TEXT NOT NULL,
	created_at   INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS incidents (
	id           TEXT PRIMARY KEY,
	status       TEXT NOT NULL,
	failure_type TEXT,
	summary      TEXT NOT NULL,
	opened_at    INTEGER NOT NULL,
	resolved_at  INTEGER
);
CREATE TABLE IF NOT EXISTS messages (
	id          INTEGER PRIMARY KEY AUTOINCREMENT,
	incident_id TEXT NOT NULL REFERENCES incidents (id),
	role        TEXT NOT NULL,
	content     TEXT NOT NULL,
	created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS messages_by_incident ON messages (incident_id, id);
CREATE TABLE IF NOT EXISTS guard_checks (
	id          INTEGER PRIMARY KEY AUTOINCREMENT,
	incident_id TEXT REFERENCES incidents (id),
	message_id  INTEGER REFERENCES messages (id),
	check_name  TEXT NOT NULL,
	passed      INTEGER NOT NULL CHECK (passed IN (0, 1)),
	detail      TEXT,
	created_at  INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS health (
	id           INTEGER PRIMARY KEY CHECK (id = 1),
	status       TEXT NOT NULL CHECK (status IN (${HEALTH_STATUSES.map((s) => `'${s}'`).join(", ")})),
	failure_type TEXT,
	started_at   INTEGER NOT NULL,
	bursts       INTEGER NOT NULL DEFAULT 0
);
`;

const UPSERT_DOCUMENT = `
INSERT INTO documents (id, kind, failure_type, title, body, created_at) VALUES (?, ?, ?, ?, ?, ?)
ON CONFLICT (id) DO UPDATE SET
	kind = excluded.kind, failure_type = excluded.failure_type, title = excluded.title,
	body = excluded.body, created_at = excluded.created_at`;

export function writeDocument(sql: SqlStorage, doc: Document): void {
	sql.exec(UPSERT_DOCUMENT, doc.id, doc.kind, doc.failureType, doc.title, doc.body, doc.createdAtMs);
}

export function countDocumentsByKind(sql: SqlStorage): Record<Kind, number> {
	const byKind: Record<Kind, number> = { runbook: 0, postmortem: 0, log: 0 };
	for (const row of sql.exec<{ kind: string; n: number }>("SELECT kind, COUNT(*) AS n FROM documents GROUP BY kind")) {
		if (isKind(row.kind)) {
			byKind[row.kind] = row.n;
		}
	}
	return byKind;
}

export interface DocumentSummaryRow {
	id: string;
	kind: Kind;
	failureType: FailureType | null;
	title: string;
	rank: number;
}

export function selectRankedDocuments(sql: SqlStorage, keys: string[], kind: Kind | null, limit: number): DocumentSummaryRow[] {
	const rawRows = sql
		.exec<{ id: string; kind: string; failure_type: string | null; title: string; rank: number }>(
			`SELECT d.id, d.kind, d.failure_type, d.title, CAST(h.key AS INTEGER) + 1 AS rank
			 FROM json_each(?1) AS h JOIN documents AS d ON d.id = h.value
			 WHERE ?2 IS NULL OR d.kind = ?2
			 ORDER BY CAST(h.key AS INTEGER) LIMIT ?3`,
			JSON.stringify(keys),
			kind,
			limit,
		)
		.toArray();

	const rows: DocumentSummaryRow[] = [];
	for (const row of rawRows) {
		if (!isKind(row.kind)) {
			throw new Error(`Unexpected document kind in SQLite row ${row.id}: ${row.kind}`);
		}
		rows.push({
			id: row.id,
			kind: row.kind,
			failureType: isFailureType(row.failure_type) ? row.failure_type : null,
			title: row.title,
			rank: row.rank,
		});
	}
	return rows;
}

export function ensureHealthRow(sql: SqlStorage, nowMs: number): void {
	sql.exec("INSERT OR IGNORE INTO health (id, status, failure_type, started_at) VALUES (1, 'HEALTHY', NULL, ?)", nowMs);
}

export function readHealth(sql: SqlStorage): Health {
	const row = sql.exec<{ status: string; failure_type: string | null; started_at: number }>("SELECT status, failure_type, started_at FROM health WHERE id = 1").one();
	if (!isHealthStatus(row.status)) {
		throw new Error(`Unexpected health status in SQLite: ${row.status}`);
	}
	return { status: row.status, failureType: isFailureType(row.failure_type) ? row.failure_type : null, startedAtMs: row.started_at };
}

export function writeHealth(sql: SqlStorage, health: Health): void {
	sql.exec("UPDATE health SET status = ?, failure_type = ?, started_at = ? WHERE id = 1", health.status, health.failureType, health.startedAtMs);
}

/** Increments and returns the burst counter, which survives Reset so every press gets new values. */
export function nextBurstNumber(sql: SqlStorage): number {
	return sql.exec<{ bursts: number }>("UPDATE health SET bursts = bursts + 1 WHERE id = 1 RETURNING bursts").one().bursts;
}

const CHAOS_GLOB = `${CHAOS_ID_PREFIX}*`;

/** Deletes all but the newest `keep` chaos rows and returns the ids it deleted. */
export function trimChaosLogs(sql: SqlStorage, keep: number): string[] {
	return sql
		.exec<{ id: string }>(
			`DELETE FROM documents WHERE id GLOB ?1 AND id NOT IN (SELECT id FROM documents WHERE id GLOB ?1 ORDER BY id DESC LIMIT ?2) RETURNING id`,
			CHAOS_GLOB,
			keep,
		)
		.toArray()
		.map((row) => row.id);
}

export function deleteChaosLogs(sql: SqlStorage): number {
	return sql.exec("DELETE FROM documents WHERE id GLOB ?", CHAOS_GLOB).rowsWritten;
}

export interface LogLine {
	id: string;
	failureType: FailureType | null;
	title: string;
	body: string;
	createdAtMs: number;
}

/** The newest chaos log lines, oldest first. Chaos ids sort by burst and line, so id order is time order. */
export function selectRecentChaosLogs(sql: SqlStorage, limit: number): LogLine[] {
	return sql
		.exec<{ id: string; failure_type: string | null; title: string; body: string; created_at: number }>(
			"SELECT * FROM (SELECT id, failure_type, title, body, created_at FROM documents WHERE id GLOB ? ORDER BY id DESC LIMIT ?) ORDER BY id",
			CHAOS_GLOB,
			limit,
		)
		.toArray()
		.map((row) => ({
			id: row.id,
			failureType: isFailureType(row.failure_type) ? row.failure_type : null,
			title: row.title,
			body: row.body,
			createdAtMs: row.created_at,
		}));
}
