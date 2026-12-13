import { decodeProposalView, isVerdict } from "../core/boundaries";
import type { RunOutcome } from "../core/chat";
import type { GuardCheck, ProposalView } from "../core/console";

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

export function selectGuardChecks(sql: SqlStorage, runId: string): GuardCheck[] {
	return sql
		.exec<{ phase: string; check_name: string; passed: number; detail: string | null; created_at: number }>(
			"SELECT phase, check_name, passed, detail, created_at FROM guard_checks WHERE run_id = ? ORDER BY id",
			runId,
		)
		.toArray()
		.map((row) => ({ phase: row.phase, name: row.check_name, passed: row.passed === 1, detail: row.detail ?? "", createdAtMs: row.created_at }));
}

/** Stores why a run proposed its action. One row per run, so a retried decide step overwrites it. */
export function writeRunProposal(sql: SqlStorage, runId: string, proposal: ProposalView, nowMs: number): void {
	sql.exec("INSERT OR REPLACE INTO run_proposals (run_id, proposal, created_at) VALUES (?, ?, ?)", runId, JSON.stringify(proposal), nowMs);
}

/** Null when the run has not reached the decide step, or when the stored row no longer decodes. */
export function selectRunProposal(sql: SqlStorage, runId: string): ProposalView | null {
	const rows = sql.exec<{ proposal: string }>("SELECT proposal FROM run_proposals WHERE run_id = ?", runId).toArray();
	if (rows.length === 0) return null;
	try {
		const decoded = decodeProposalView(JSON.parse(rows[0].proposal));
		if (decoded.ok) return decoded.value;
		console.error(JSON.stringify({ event: "invalid_run_proposal", runId, error: decoded.error }));
	} catch (error) {
		console.error(JSON.stringify({ event: "invalid_run_proposal", runId, error: error instanceof Error ? error.message : String(error) }));
	}
	return null;
}

/** Runs that wrote any audit row, newest activity first. */
export function selectRecentRunIds(sql: SqlStorage, limit: number): string[] {
	return sql
		.exec<{ run_id: string }>("SELECT run_id FROM guard_checks WHERE run_id IS NOT NULL GROUP BY run_id ORDER BY MAX(id) DESC LIMIT ?", limit)
		.toArray()
		.map((row) => row.run_id);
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

/**
 * The newest remediation applied to the newest incident, open or resolved, with its verdict once verify-healing
 * has judged it. A new incident has none until its own run applies, rather than showing the previous incident's.
 */
export function selectLatestRunOutcome(sql: SqlStorage): RunOutcome | null {
	const rows = sql
		.exec<{ run_id: string; action_id: string; applied_at: number; verdict: string | null }>(
			`SELECT r.run_id, r.action_id, r.applied_at, v.verdict FROM remediations r LEFT JOIN verifications v ON v.run_id = r.run_id
			 WHERE r.incident_id = (SELECT id FROM incidents ORDER BY opened_at DESC, rowid DESC LIMIT 1)
			 ORDER BY r.applied_at DESC, r.rowid DESC LIMIT 1`,
		)
		.toArray();
	if (rows.length === 0) return null;
	const [row] = rows;
	return { runId: row.run_id, actionId: row.action_id, appliedAtMs: row.applied_at, verdict: isVerdict(row.verdict) ? row.verdict : null };
}
