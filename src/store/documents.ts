import { isFailureType, isKind } from "../core/boundaries";
import { LEARNED_POSTMORTEM_PREFIX } from "../core/learn";
import { burstIdPrefix, CHAOS_ID_PREFIX, type LogLine } from "../core/chaos";
import type { LineCount } from "../core/effects";
import type { Document, FailureType, Kind } from "../core/seed";

const UPSERT_DOCUMENT = `
INSERT INTO documents (id, kind, failure_type, title, body, created_at) VALUES (?, ?, ?, ?, ?, ?)
ON CONFLICT (id) DO UPDATE SET
	kind = excluded.kind, failure_type = excluded.failure_type, title = excluded.title,
	body = excluded.body, created_at = excluded.created_at`;

export function writeDocument(sql: SqlStorage, doc: Document): void {
	sql.exec(UPSERT_DOCUMENT, doc.id, doc.kind, doc.failureType, doc.title, doc.body, doc.createdAtMs);
}

export function deleteDocument(sql: SqlStorage, id: string): boolean {
	return sql.exec("DELETE FROM documents WHERE id = ?", id).rowsWritten > 0;
}

export function selectDocument(sql: SqlStorage, id: string): Document | null {
	const rows = sql
		.exec<{ id: string; kind: string; failure_type: string | null; title: string; body: string; created_at: number }>(
			"SELECT id, kind, failure_type, title, body, created_at FROM documents WHERE id = ?",
			id,
		)
		.toArray();
	if (rows.length === 0) return null;
	const [row] = rows;
	if (!isKind(row.kind)) throw new Error(`Unexpected document kind in SQLite row ${row.id}: ${row.kind}`);
	return { id: row.id, kind: row.kind, failureType: isFailureType(row.failure_type) ? row.failure_type : null, title: row.title, body: row.body, createdAtMs: row.created_at };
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
	body: string;
	createdAtMs: number;
	rank: number;
}

export function selectRankedDocuments(sql: SqlStorage, keys: string[], kind: Kind | null, limit: number | null): DocumentSummaryRow[] {
	const rawRows = sql
		.exec<{ id: string; kind: string; failure_type: string | null; title: string; body: string; created_at: number; rank: number }>(
			`SELECT d.id, d.kind, d.failure_type, d.title, d.body, d.created_at, CAST(h.key AS INTEGER) + 1 AS rank
			 FROM json_each(?1) AS h JOIN documents AS d ON d.id = h.value
			 WHERE ?2 IS NULL OR d.kind = ?2
			 ORDER BY CAST(h.key AS INTEGER) LIMIT ?3`,
			JSON.stringify(keys),
			kind,
			limit ?? keys.length,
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
			body: row.body,
			createdAtMs: row.created_at,
			rank: row.rank,
		});
	}
	return rows;
}

export function selectNewestLearnedPostmortem(sql: SqlStorage, failureType: FailureType): Document | null {
	const rows = sql
		.exec<{ id: string; title: string; body: string; created_at: number }>(
			"SELECT id, title, body, created_at FROM documents WHERE kind = 'postmortem' AND id GLOB ? AND failure_type = ? ORDER BY created_at DESC, rowid DESC LIMIT 1",
			`${LEARNED_POSTMORTEM_PREFIX}*`,
			failureType,
		)
		.toArray();
	if (rows.length === 0) return null;
	const [row] = rows;
	return { id: row.id, kind: "postmortem", failureType, title: row.title, body: row.body, createdAtMs: row.created_at };
}

const CHAOS_GLOB = `${CHAOS_ID_PREFIX}*`;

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

function toLogLine(row: { id: string; failure_type: string | null; title: string; body: string; created_at: number }): LogLine {
	return { id: row.id, failureType: isFailureType(row.failure_type) ? row.failure_type : null, title: row.title, body: row.body, createdAtMs: row.created_at };
}

export function selectBurstLogs(sql: SqlStorage, burst: number): LogLine[] {
	return sql
		.exec<{ id: string; failure_type: string | null; title: string; body: string; created_at: number }>(
			"SELECT id, failure_type, title, body, created_at FROM documents WHERE id GLOB ? ORDER BY id",
			`${burstIdPrefix(burst)}*`,
		)
		.toArray()
		.map(toLogLine);
}

export function countChaosLogsAfter(sql: SqlStorage, afterMs: number): LineCount {
	return sql
		.exec<{ lines: number; failing: number }>(
			"SELECT COUNT(*) AS lines, COALESCE(SUM(substr(title, -5) <> ' INFO'), 0) AS failing FROM documents WHERE id GLOB ? AND created_at > ?",
			CHAOS_GLOB,
			afterMs,
		)
		.one();
}

export function selectRunbooks(sql: SqlStorage): Document[] {
	return sql
		.exec<{ id: string; kind: string; failure_type: string | null; title: string; body: string; created_at: number }>(
			"SELECT id, kind, failure_type, title, body, created_at FROM documents WHERE kind = 'runbook' ORDER BY created_at DESC, id ASC",
		)
		.toArray()
		.map((row): Document => ({
			id: row.id,
			kind: "runbook",
			failureType: isFailureType(row.failure_type) ? row.failure_type : null,
			title: row.title,
			body: row.body,
			createdAtMs: row.created_at,
		}));
}

export function countCustomRunbooks(sql: SqlStorage, prefix: string): number {
	return sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM documents WHERE kind = 'runbook' AND id GLOB ?", `${prefix}*`).one().n;
}

export function deleteCustomRunbooks(sql: SqlStorage, prefix: string): string[] {
	return sql
		.exec<{ id: string }>("DELETE FROM documents WHERE kind = 'runbook' AND id GLOB ? RETURNING id", `${prefix}*`)
		.toArray()
		.map((row) => row.id);
}
