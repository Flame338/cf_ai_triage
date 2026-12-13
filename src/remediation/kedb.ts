import { isActionId, type ActionId } from "../core/actions";
import { isFailureType, isKnownErrorStatus, isVerdict } from "../core/boundaries";
import type { Health, Verdict } from "../core/chaos";
import { buildPostmortem, postmortemId, type DiagnosisNotes } from "../core/learn";
import { CHAOS_GLOB, toLogLine, writeDocument } from "../store/documents";
import { ensureOpenIncident, readHealth, resolveOpenIncidents, writeHealth } from "../store/state";
import { selectRemediation, writeGuardChecks } from "../store/audit";
import type { LogLine } from "../core/chaos";
import type { Document, FailureType } from "../core/seed";
import { matchTemplates, type KnownErrorStatus, type Overlap } from "../core/templates";

/**
 * The SQLite side of the Known Error Database: the fast-path lookup before diagnosis, and the
 * verification after a fix that decides whether the KEDB keeps the fix. Callers run each function
 * inside one storage transaction, so the checks and what they record commit together.
 */

export type KedbLookup =
	| { hit: true; knownErrorId: string; actionId: ActionId; overlap: Overlap }
	| { hit: false; reason: string; best: { id: string; overlap: Overlap } | null };

/**
 * Matches the incident's templates against the active entries and records the result under the run's "kedb" phase.
 * A miss is the normal way into the slow path, not a failed check, so both rows pass; the detail says which path.
 */
export function lookupNow(sql: SqlStorage, runId: string, templates: readonly string[], nowMs: number): KedbLookup {
	const match = matchTemplates(templates, selectKnownErrors(sql, true));
	const lookup: KedbLookup = match.hit
		? { hit: true, knownErrorId: match.entry.id, actionId: match.entry.actionId, overlap: match.overlap }
		: { hit: false, reason: match.reason, best: match.best };
	const scores = (id: string, o: Overlap) => `${id}: jaccard ${o.jaccard.toFixed(2)}, containment ${o.containment.toFixed(2)}`;
	writeGuardChecks(
		sql,
		runId,
		"kedb",
		ensureOpenIncident(sql, readHealth(sql)),
		[
			{ name: "source", passed: true, detail: lookup.hit ? "kedb" : "llama" },
			{
				name: "kedb_match",
				passed: true,
				detail: lookup.hit
					? `${scores(lookup.knownErrorId, lookup.overlap)}; proposes ${lookup.actionId}`
					: `miss: ${lookup.reason}${lookup.best === null ? "" : ` (best ${scores(lookup.best.id, lookup.best.overlap)})`}; falling back to search and diagnosis`,
			},
		],
		nowMs,
	);
	return lookup;
}

export interface VerifyRequest {
	/** The event-time watermark: only lines logged after it count as evidence. */
	appliedAtMs: number;
	actionId: ActionId;
	/** The incident's templates, as collected before the fix. */
	templates: string[];
	/** The entry that proposed the fix on the fast path; null when the diagnosis did. */
	knownErrorId: string | null;
	/** For the postmortem a verified fix leaves. */
	notes: DiagnosisNotes;
}

export interface Verification {
	verdict: Verdict;
	/** Lines logged after the fix, and how many of them were WARN or ERROR. */
	lines: number;
	failing: number;
	/** The entry the KEDB retained (verified) or demoted (failed); null when the KEDB did not change. */
	knownErrorId: string | null;
	/** The generated postmortem a verified fix leaves; null otherwise. */
	postmortemId: string | null;
	health: Health;
	/** True when this run was already verified and the stored verdict is returned unchanged. */
	replayed: boolean;
}

/**
 * Reads the lines logged after the fix and decides once per run:
 * - verified (lines, none failing): HEALING becomes HEALTHY, the incident is resolved, the KEDB keeps the
 *   fix, and a generated postmortem is written; the caller indexes the returned document.
 * - failed (any WARN or ERROR line): HEALING becomes DEGRADED, the incident stays open, the fix is not kept,
 *   and an entry that proposed it on the fast path is demoted.
 * - inconclusive (no lines): nothing changes, and a human is asked to check.
 * A run that was already verified returns its stored verdict, so a retried step changes nothing.
 */
export function verifyNow(sql: SqlStorage, runId: string, request: VerifyRequest, nowMs: number): { verification: Verification; postmortem: Document | null } {
	const done = selectVerification(sql, runId);
	if (done !== null) return { verification: toVerification(done, readHealth(sql), true), postmortem: null };

	const lines = selectChaosLogsAfter(sql, request.appliedAtMs);
	const failing = lines.filter((line) => !line.title.endsWith(" INFO")).length;
	const verdict: Verdict = lines.length === 0 ? "inconclusive" : failing > 0 ? "failed" : "verified";

	const before = readHealth(sql);
	const incidentId = ensureOpenIncident(sql, before);
	const healing = before.status === "HEALING";
	let knownErrorId: string | null = null;
	let postmortem: Document | null = null;
	let transition = `health stays ${before.status}`;
	if (verdict === "verified") {
		knownErrorId = retainNow(sql, runId, request, before, nowMs);
		postmortem = buildPostmortem({
			runId,
			failureType: before.failureType,
			actionId: request.actionId,
			approvedBy: selectRemediation(sql, runId)?.approvedBy ?? "policy",
			openedAtMs: incidentId === null ? request.appliedAtMs : openedAt(sql, incidentId),
			resolvedAtMs: nowMs,
			knownErrorId,
			templates: request.templates,
			...request.notes,
		});
		writeDocument(sql, postmortem);
		if (healing) {
			writeHealth(sql, { status: "HEALTHY", failureType: null, startedAtMs: nowMs });
			resolveOpenIncidents(sql, nowMs);
			transition = "HEALING -> HEALTHY; incident resolved";
		}
	} else if (verdict === "failed") {
		if (request.knownErrorId !== null) {
			demoteKnownError(sql, request.knownErrorId, nowMs);
			knownErrorId = request.knownErrorId;
		}
		if (healing) {
			writeHealth(sql, { status: "DEGRADED", failureType: before.failureType, startedAtMs: nowMs });
			transition = "HEALING -> DEGRADED; incident stays open";
		}
	}

	const row: VerificationRow = { runId, incidentId, verdict, knownErrorId, lines: lines.length, failing, createdAtMs: nowMs };
	insertVerification(sql, row);
	writeGuardChecks(
		sql,
		runId,
		"verify",
		incidentId,
		[
			{ name: "post_action_telemetry", passed: lines.length > 0, detail: `${lines.length} lines logged after the fix at ${new Date(request.appliedAtMs).toISOString()}, ${failing} WARN or ERROR` },
			{ name: "healing_verified", passed: verdict === "verified", detail: `${verdict}: ${transition}` },
			{ name: "kedb_update", passed: verdict !== "failed", detail: describeKedbUpdate(verdict, request, knownErrorId) },
			{ name: "escalated_to_human", passed: verdict !== "inconclusive", detail: verdict === "inconclusive" ? "no telemetry after the fix; a human must check whether it worked" : "not needed" },
		],
		nowMs,
	);
	return { verification: toVerification(row, readHealth(sql), false), postmortem };
}

function openedAt(sql: SqlStorage, incidentId: string): number {
	return sql.exec<{ opened_at: number }>("SELECT opened_at FROM incidents WHERE id = ?", incidentId).one().opened_at;
}

/**
 * Keeps a verified fix. A fast-path run counts toward the entry that proposed it. A diagnosed run
 * joins the active entry with the same action that its templates match, or starts a new entry.
 * Either way the entry learns the run's templates. Called once per run, behind the verifications row.
 */
function retainNow(sql: SqlStorage, runId: string, request: VerifyRequest, health: Health, nowMs: number): string {
	let id = request.knownErrorId;
	if (id === null) {
		const match = matchTemplates(
			request.templates,
			selectKnownErrors(sql, true).filter((e) => e.actionId === request.actionId),
		);
		id = match.hit ? match.entry.id : `ke-${runId}`;
		if (!match.hit) insertKnownError(sql, { id, failureType: health.failureType, actionId: request.actionId }, nowMs);
	}
	addKnownErrorTemplates(sql, id, request.templates);
	countKnownErrorVerified(sql, id, nowMs);
	return id;
}

function describeKedbUpdate(verdict: Verdict, request: VerifyRequest, knownErrorId: string | null): string {
	switch (verdict) {
		case "verified":
			return `retained ${request.actionId} as ${knownErrorId}`;
		case "failed":
			return request.knownErrorId === null ? `not retained: ${request.actionId} did not heal the system` : `demoted ${request.knownErrorId}: its fix did not heal the system`;
		case "inconclusive":
			return "unchanged: nothing to judge the fix by";
	}
}

function toVerification(row: VerificationRow, health: Health, replayed: boolean): Verification {
	return {
		verdict: row.verdict,
		lines: row.lines,
		failing: row.failing,
		knownErrorId: row.knownErrorId,
		postmortemId: row.verdict === "verified" ? postmortemId(row.runId) : null,
		health,
		replayed,
	};
}

export interface KnownErrorRow {
	id: string;
	failureType: FailureType | null;
	actionId: ActionId;
	status: KnownErrorStatus;
	verifiedCount: number;
	failedCount: number;
	templates: string[];
	createdAtMs: number;
	updatedAtMs: number;
}

/** Every KEDB entry with its templates, or only the active ones. */
export function selectKnownErrors(sql: SqlStorage, onlyActive: boolean): KnownErrorRow[] {
	const rows = sql
		.exec<{ id: string; failure_type: string | null; action_id: string; status: string; verified_count: number; failed_count: number; created_at: number; updated_at: number; templates: string }>(
			`SELECT k.id, k.failure_type, k.action_id, k.status, k.verified_count, k.failed_count, k.created_at, k.updated_at,
				(SELECT json_group_array(template) FROM (SELECT template FROM known_error_templates WHERE known_error_id = k.id ORDER BY template)) AS templates
			 FROM known_errors AS k WHERE ?1 = 0 OR k.status = 'active' ORDER BY k.created_at, k.id`,
			onlyActive ? 1 : 0,
		)
		.toArray();
	return rows.map((row) => {
		if (!isActionId(row.action_id) || !isKnownErrorStatus(row.status)) {
			throw new Error(`Unexpected known error row ${row.id}: action ${row.action_id}, status ${row.status}`);
		}
		const templates: unknown = JSON.parse(row.templates);
		return {
			id: row.id,
			failureType: isFailureType(row.failure_type) ? row.failure_type : null,
			actionId: row.action_id,
			status: row.status,
			verifiedCount: row.verified_count,
			failedCount: row.failed_count,
			templates: Array.isArray(templates) ? templates.filter((t): t is string => typeof t === "string") : [],
			createdAtMs: row.created_at,
			updatedAtMs: row.updated_at,
		};
	});
}

function insertKnownError(sql: SqlStorage, row: { id: string; failureType: FailureType | null; actionId: ActionId }, nowMs: number): void {
	sql.exec(
		"INSERT INTO known_errors (id, failure_type, action_id, status, created_at, updated_at) VALUES (?, ?, ?, 'active', ?, ?)",
		row.id,
		row.failureType,
		row.actionId,
		nowMs,
		nowMs,
	);
}

/** Adds templates to an entry; ones it already has are left alone. */
function addKnownErrorTemplates(sql: SqlStorage, id: string, templates: readonly string[]): void {
	for (const template of templates) {
		sql.exec("INSERT OR IGNORE INTO known_error_templates (known_error_id, template) VALUES (?, ?)", id, template);
	}
}

function countKnownErrorVerified(sql: SqlStorage, id: string, nowMs: number): void {
	sql.exec("UPDATE known_errors SET verified_count = verified_count + 1, updated_at = ? WHERE id = ?", nowMs, id);
}

/** Counts a failed verification and takes the entry off the fast path. */
function demoteKnownError(sql: SqlStorage, id: string, nowMs: number): void {
	sql.exec("UPDATE known_errors SET failed_count = failed_count + 1, status = 'demoted', updated_at = ? WHERE id = ?", nowMs, id);
}

export function deleteKnownErrors(sql: SqlStorage): number {
	sql.exec("DELETE FROM known_error_templates");
	return sql.exec("DELETE FROM known_errors").rowsWritten;
}

interface VerificationRow {
	runId: string;
	incidentId: string | null;
	verdict: Verdict;
	knownErrorId: string | null;
	lines: number;
	failing: number;
	createdAtMs: number;
}

function selectVerification(sql: SqlStorage, runId: string): VerificationRow | null {
	const rows = sql
		.exec<{ run_id: string; incident_id: string | null; verdict: string; known_error_id: string | null; lines: number; failing: number; created_at: number }>(
			"SELECT run_id, incident_id, verdict, known_error_id, lines, failing, created_at FROM verifications WHERE run_id = ?",
			runId,
		)
		.toArray();
	if (rows.length === 0) return null;
	const [row] = rows;
	if (!isVerdict(row.verdict)) throw new Error(`Unexpected verdict in SQLite row ${row.run_id}: ${row.verdict}`);
	return { runId: row.run_id, incidentId: row.incident_id, verdict: row.verdict, knownErrorId: row.known_error_id, lines: row.lines, failing: row.failing, createdAtMs: row.created_at };
}

function insertVerification(sql: SqlStorage, row: VerificationRow): void {
	sql.exec(
		"INSERT INTO verifications (run_id, incident_id, verdict, known_error_id, lines, failing, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
		row.runId,
		row.incidentId,
		row.verdict,
		row.knownErrorId,
		row.lines,
		row.failing,
		row.createdAtMs,
	);
}

/** Chaos lines with an event time strictly after `afterMs`, oldest first. */
function selectChaosLogsAfter(sql: SqlStorage, afterMs: number): LogLine[] {
	return sql
		.exec<{ id: string; failure_type: string | null; title: string; body: string; created_at: number }>(
			"SELECT id, failure_type, title, body, created_at FROM documents WHERE id GLOB ? AND created_at > ? ORDER BY created_at, id",
			CHAOS_GLOB,
			afterMs,
		)
		.toArray()
		.map(toLogLine);
}
