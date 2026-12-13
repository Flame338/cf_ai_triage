import type { ActionId } from "./actions";
import { checkApply, type Approval } from "./guard";
import { buildPostmortem, logSignature } from "./learn";
import type { PolicyCheck } from "./policy";
import { insertRemediation, selectRecentChaosLogs, selectRemediation, writeDocument, writeHealth } from "./schema";
import type { Document, FailureType } from "./seed";

/**
 * The heal-and-learn step's SQLite side. In one transaction it re-checks the policy, applies the
 * fix (health back to HEALTHY), resolves the incident with its time to resolve, writes a postmortem
 * document, and saves a known error: the failure's log signature linked to the fix that worked.
 * LuxCore indexes the postmortem afterwards, from the returned document.
 */

/** Log lines read for the signature; one burst is 30, so this covers the incident. */
const SIGNATURE_LOG_LINES = 60;

export type HealResult =
	| {
			status: "healed";
			actionId: ActionId;
			incidentId: string;
			approvedBy: string;
			signature: string;
			postmortemId: string;
			timeToResolveMs: number;
			healedAtMs: number;
			/** True when this run had already healed and the stored result came back. */
			replayed: boolean;
	  }
	| { status: "skipped"; actionId: ActionId; reason: string; checks: PolicyCheck[] };

export interface KnownError {
	runId: string;
	signature: string;
	templates: string[];
	failureType: string | null;
	actionId: string;
	postmortemId: string;
	timeToResolveMs: number;
	createdAtMs: number;
}

export interface DiagnosisNotes {
	summary: string;
	rootCause: string;
}

/** Heals at most once per run. `postmortem` is the document to index, or null when nothing was written. */
export function healNow(
	sql: SqlStorage,
	runId: string,
	action: ActionId,
	approval: Approval,
	notes: DiagnosisNotes,
	nowMs: number,
): { result: HealResult; postmortem: Document | null } {
	const done = selectRemediation(sql, runId);
	const known = done === null ? null : selectKnownError(sql, runId);
	if (done !== null && known !== null) {
		return {
			result: {
				status: "healed",
				actionId: action,
				incidentId: done.incidentId,
				approvedBy: done.approvedBy,
				signature: known.signature,
				postmortemId: known.postmortemId,
				timeToResolveMs: known.timeToResolveMs,
				healedAtMs: done.appliedAtMs,
				replayed: true,
			},
			postmortem: null,
		};
	}

	const check = checkApply(sql, runId, action, approval, nowMs);
	if (!check.permitted || check.incidentId === null) {
		return { result: { status: "skipped", actionId: action, reason: check.reason, checks: check.checks }, postmortem: null };
	}
	const incidentId = check.incidentId;
	const failureType: FailureType | null = check.health.failureType;
	const openedAtMs = sql.exec<{ opened_at: number }>("SELECT opened_at FROM incidents WHERE id = ?", incidentId).one().opened_at;
	const timeToResolveMs = nowMs - openedAtMs;
	const signature = logSignature(selectRecentChaosLogs(sql, SIGNATURE_LOG_LINES), failureType);
	const approvedBy = approval.kind === "human" ? approval.by : "policy";
	const postmortem = buildPostmortem({ runId, failureType, actionId: action, approvedBy, openedAtMs, resolvedAtMs: nowMs, signature, ...notes });

	insertRemediation(sql, { runId, incidentId, actionId: action, approvedBy, appliedAtMs: nowMs });
	writeDocument(sql, postmortem);
	sql.exec(
		`INSERT INTO known_errors (run_id, signature, templates, failure_type, action_id, postmortem_id, ttr_ms, created_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		runId,
		signature.id,
		JSON.stringify(signature.templates),
		failureType,
		action,
		postmortem.id,
		timeToResolveMs,
		nowMs,
	);
	sql.exec("UPDATE incidents SET status = 'resolved', resolved_at = ? WHERE id = ?", nowMs, incidentId);
	writeHealth(sql, { status: "HEALTHY", failureType: null, startedAtMs: nowMs });

	return {
		result: { status: "healed", actionId: action, incidentId, approvedBy, signature: signature.id, postmortemId: postmortem.id, timeToResolveMs, healedAtMs: nowMs, replayed: false },
		postmortem,
	};
}

type KnownErrorRow = { run_id: string; signature: string; templates: string; failure_type: string | null; action_id: string; postmortem_id: string; ttr_ms: number; created_at: number };

const KNOWN_ERROR_COLUMNS = "run_id, signature, templates, failure_type, action_id, postmortem_id, ttr_ms, created_at";

export function selectKnownErrors(sql: SqlStorage): KnownError[] {
	return sql.exec<KnownErrorRow>(`SELECT ${KNOWN_ERROR_COLUMNS} FROM known_errors ORDER BY created_at`).toArray().map(toKnownError);
}

function selectKnownError(sql: SqlStorage, runId: string): KnownError | null {
	const rows = sql.exec<KnownErrorRow>(`SELECT ${KNOWN_ERROR_COLUMNS} FROM known_errors WHERE run_id = ?`, runId).toArray();
	return rows.length === 0 ? null : toKnownError(rows[0]);
}

function toKnownError(row: KnownErrorRow): KnownError {
	const parsed: unknown = JSON.parse(row.templates);
	const templates = Array.isArray(parsed) ? parsed.filter((t): t is string => typeof t === "string") : [];
	return {
		runId: row.run_id,
		signature: row.signature,
		templates,
		failureType: row.failure_type,
		actionId: row.action_id,
		postmortemId: row.postmortem_id,
		timeToResolveMs: row.ttr_ms,
		createdAtMs: row.created_at,
	};
}
