import { isFailureType, isHealthStatus, isKind } from "./boundaries";
import { burstIdPrefix, CHAOS_ID_PREFIX, HEALTH_STATUSES, VERDICTS, type Health } from "./chaos";
import { KNOWN_ERROR_STATUSES } from "./templates";
import { KINDS, type Document, type FailureType, type Kind } from "./seed";

const SCHEMA = `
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
CREATE TABLE IF NOT EXISTS guard_checks (
	id          INTEGER PRIMARY KEY AUTOINCREMENT,
	incident_id TEXT REFERENCES incidents (id),
	check_name  TEXT NOT NULL,
	passed      INTEGER NOT NULL CHECK (passed IN (0, 1)),
	detail      TEXT,
	created_at  INTEGER NOT NULL,
	run_id      TEXT,
	phase       TEXT
);
CREATE TABLE IF NOT EXISTS remediations (
	run_id      TEXT PRIMARY KEY,
	incident_id TEXT NOT NULL REFERENCES incidents (id),
	action_id   TEXT NOT NULL,
	approved_by TEXT NOT NULL,
	applied_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS remediations_by_incident ON remediations (incident_id);
CREATE TABLE IF NOT EXISTS controls (
	id          INTEGER PRIMARY KEY CHECK (id = 1),
	kill_switch INTEGER NOT NULL DEFAULT 0 CHECK (kill_switch IN (0, 1))
);
CREATE TABLE IF NOT EXISTS known_errors (
	id             TEXT PRIMARY KEY,
	failure_type   TEXT,
	action_id      TEXT NOT NULL,
	status         TEXT NOT NULL CHECK (status IN (${KNOWN_ERROR_STATUSES.map((s) => `'${s}'`).join(", ")})),
	verified_count INTEGER NOT NULL DEFAULT 0,
	failed_count   INTEGER NOT NULL DEFAULT 0,
	created_at     INTEGER NOT NULL,
	updated_at     INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS known_error_templates (
	known_error_id TEXT NOT NULL REFERENCES known_errors (id),
	template       TEXT NOT NULL,
	PRIMARY KEY (known_error_id, template)
);
CREATE TABLE IF NOT EXISTS verifications (
	run_id         TEXT PRIMARY KEY,
	incident_id    TEXT REFERENCES incidents (id),
	verdict        TEXT NOT NULL CHECK (verdict IN (${VERDICTS.map((v) => `'${v}'`).join(", ")})),
	known_error_id TEXT,
	lines          INTEGER NOT NULL,
	failing        INTEGER NOT NULL,
	created_at     INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS health (
	id           INTEGER PRIMARY KEY CHECK (id = 1),
	status       TEXT NOT NULL CHECK (status IN (${HEALTH_STATUSES.map((s) => `'${s}'`).join(", ")})),
	failure_type TEXT,
	started_at   INTEGER NOT NULL,
	bursts       INTEGER NOT NULL DEFAULT 0
);
`;

/** Columns added after a table first shipped; CREATE TABLE IF NOT EXISTS leaves existing tables alone. */
const ADDED_COLUMNS = [
	["guard_checks", "run_id", "TEXT"],
	["guard_checks", "phase", "TEXT"],
] as const;

// Never written: the chat `messages` table and the column that referenced it. The column goes first, since a
// foreign key naming a dropped table makes every later guard_checks insert fail with "no such table".
const DROPPED_COLUMNS = [["guard_checks", "message_id"]] as const;
const DROPPED_TABLES = ["messages"] as const;

const hasColumn = (sql: SqlStorage, table: string, column: string) => sql.exec<{ name: string }>(`PRAGMA table_info(${table})`).toArray().some((c) => c.name === column);

/** Applies SCHEMA, adds columns that older stores lack, drops retired ones, then builds indexes over those columns. */
export function migrate(sql: SqlStorage, nowMs: number): void {
	sql.exec(SCHEMA);
	for (const [table, column, type] of ADDED_COLUMNS) {
		if (!hasColumn(sql, table, column)) sql.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
	}
	for (const [table, column] of DROPPED_COLUMNS) {
		if (hasColumn(sql, table, column)) sql.exec(`ALTER TABLE ${table} DROP COLUMN ${column}`);
	}
	for (const table of DROPPED_TABLES) sql.exec(`DROP TABLE IF EXISTS ${table}`);
	// One row per check per phase of a run, so a retried step overwrites its rows instead of adding more.
	sql.exec("CREATE UNIQUE INDEX IF NOT EXISTS guard_checks_by_run ON guard_checks (run_id, phase, check_name)");
	sql.exec("INSERT OR IGNORE INTO controls (id, kill_switch) VALUES (1, 0)");
	ensureHealthRow(sql, nowMs);
}

const UPSERT_DOCUMENT = `
INSERT INTO documents (id, kind, failure_type, title, body, created_at) VALUES (?, ?, ?, ?, ?, ?)
ON CONFLICT (id) DO UPDATE SET
	kind = excluded.kind, failure_type = excluded.failure_type, title = excluded.title,
	body = excluded.body, created_at = excluded.created_at`;

export function writeDocument(sql: SqlStorage, doc: Document): void {
	sql.exec(UPSERT_DOCUMENT, doc.id, doc.kind, doc.failureType, doc.title, doc.body, doc.createdAtMs);
}

/** Deletes one document and says whether it existed. */
export function deleteDocument(sql: SqlStorage, id: string): boolean {
	return sql.exec("DELETE FROM documents WHERE id = ?", id).rowsWritten > 0;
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

function ensureHealthRow(sql: SqlStorage, nowMs: number): void {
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

/** The number of the newest burst; the open incident, if any, is that burst's, because chaos only fires while HEALTHY. */
export function readBurstNumber(sql: SqlStorage): number {
	return sql.exec<{ bursts: number }>("SELECT bursts FROM health WHERE id = 1").one().bursts;
}

/** Increments and returns the burst counter, which survives Reset so every press gets new values. */
export function nextBurstNumber(sql: SqlStorage): number {
	return sql.exec<{ bursts: number }>("UPDATE health SET bursts = bursts + 1 WHERE id = 1 RETURNING bursts").one().bursts;
}

export const CHAOS_GLOB = `${CHAOS_ID_PREFIX}*`;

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
		.map(toLogLine);
}

export function toLogLine(row: { id: string; failure_type: string | null; title: string; body: string; created_at: number }): LogLine {
	return { id: row.id, failureType: isFailureType(row.failure_type) ? row.failure_type : null, title: row.title, body: row.body, createdAtMs: row.created_at };
}

/** Every line of one burst, including the post-action lines written for it, oldest first. */
export function selectBurstLogs(sql: SqlStorage, burst: number): LogLine[] {
	return sql
		.exec<{ id: string; failure_type: string | null; title: string; body: string; created_at: number }>(
			"SELECT id, failure_type, title, body, created_at FROM documents WHERE id GLOB ? ORDER BY id",
			`${burstIdPrefix(burst)}*`,
		)
		.toArray()
		.map(toLogLine);
}

/**
 * The open incident's id, opening one if health is unhealthy and none is open; null when HEALTHY.
 * Stores that went DEGRADED before incidents were recorded get theirs on first use.
 */
export function ensureOpenIncident(sql: SqlStorage, health: Health): string | null {
	if (health.status === "HEALTHY") return null;
	const open = sql.exec<{ id: string }>("SELECT id FROM incidents WHERE resolved_at IS NULL ORDER BY opened_at DESC LIMIT 1").toArray();
	if (open.length > 0) return open[0].id;
	const id = `inc-${health.startedAtMs}`;
	sql.exec(
		"INSERT OR IGNORE INTO incidents (id, status, failure_type, summary, opened_at) VALUES (?, 'open', ?, ?, ?)",
		id,
		health.failureType,
		`${health.failureType ?? "unknown failure"} reported`,
		health.startedAtMs,
	);
	return id;
}

export function resolveOpenIncidents(sql: SqlStorage, nowMs: number): void {
	sql.exec("UPDATE incidents SET status = 'resolved', resolved_at = ? WHERE resolved_at IS NULL", nowMs);
}

export function readKillSwitch(sql: SqlStorage): boolean {
	return sql.exec<{ kill_switch: number }>("SELECT kill_switch FROM controls WHERE id = 1").one().kill_switch === 1;
}

export function writeKillSwitch(sql: SqlStorage, on: boolean): void {
	sql.exec("UPDATE controls SET kill_switch = ? WHERE id = 1", on ? 1 : 0);
}

export interface GuardCheckRow {
	phase: string;
	name: string;
	passed: boolean;
	detail: string;
	createdAtMs: number;
}

export function writeGuardChecks(sql: SqlStorage, runId: string, phase: string, incidentId: string | null, checks: { name: string; passed: boolean; detail: string }[], nowMs: number): void {
	for (const c of checks) {
		sql.exec(
			`INSERT INTO guard_checks (incident_id, run_id, phase, check_name, passed, detail, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)
			 ON CONFLICT (run_id, phase, check_name) DO UPDATE SET
				incident_id = excluded.incident_id, passed = excluded.passed, detail = excluded.detail, created_at = excluded.created_at`,
			incidentId,
			runId,
			phase,
			c.name,
			c.passed ? 1 : 0,
			c.detail,
			nowMs,
		);
	}
}

export function selectGuardChecks(sql: SqlStorage, runId: string): GuardCheckRow[] {
	return sql
		.exec<{ phase: string; check_name: string; passed: number; detail: string | null; created_at: number }>(
			"SELECT phase, check_name, passed, detail, created_at FROM guard_checks WHERE run_id = ? ORDER BY id",
			runId,
		)
		.toArray()
		.map((row) => ({ phase: row.phase, name: row.check_name, passed: row.passed === 1, detail: row.detail ?? "", createdAtMs: row.created_at }));
}

export interface RemediationRow {
	runId: string;
	incidentId: string;
	actionId: string;
	approvedBy: string;
	appliedAtMs: number;
}

export function selectRemediation(sql: SqlStorage, runId: string): RemediationRow | null {
	const rows = sql
		.exec<{ run_id: string; incident_id: string; action_id: string; approved_by: string; applied_at: number }>(
			"SELECT run_id, incident_id, action_id, approved_by, applied_at FROM remediations WHERE run_id = ?",
			runId,
		)
		.toArray();
	if (rows.length === 0) return null;
	const [row] = rows;
	return { runId: row.run_id, incidentId: row.incident_id, actionId: row.action_id, approvedBy: row.approved_by, appliedAtMs: row.applied_at };
}

/** Remediations applied to an incident by runs other than `exceptRunId`, so a run's own retry does not count against it. */
export function countRemediations(sql: SqlStorage, incidentId: string, exceptRunId: string): number {
	return sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM remediations WHERE incident_id = ? AND run_id != ?", incidentId, exceptRunId).one().n;
}

export function insertRemediation(sql: SqlStorage, row: RemediationRow): void {
	sql.exec(
		"INSERT INTO remediations (run_id, incident_id, action_id, approved_by, applied_at) VALUES (?, ?, ?, ?, ?)",
		row.runId,
		row.incidentId,
		row.actionId,
		row.approvedBy,
		row.appliedAtMs,
	);
}
