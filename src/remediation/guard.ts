import type { ActionId } from "../core/actions";
import { decideApproval, DISRUPTION_BUDGET, type ApprovalDecision, type PolicyCheck } from "../core/policy";
import type { DiagnoseOutcome } from "../core/diagnosis";
import type { Health } from "../core/chaos";
import { countRemediations, insertRemediation, selectRemediation, writeGuardChecks } from "../store/audit";
import { ensureOpenIncident, readHealth, readKillSwitch, writeHealth } from "../store/state";

/**
 * The SQLite side of the approval policy: reads live health, the kill switch and the disruption
 * budget, runs the pure decideApproval, and writes every check to guard_checks. Callers run each
 * function inside one storage transaction so the checks and what they guard commit together.
 */

/** How a run got permission to apply: the policy said auto, or a human answered the approval event. */
export type Approval = { kind: "policy" } | { kind: "human"; by: string };

/** What happened at the human-in-the-loop step. */
export type ApprovalRecord =
	| { status: "not_needed" }
	| { status: "approved"; by: string }
	| { status: "rejected"; by: string }
	| { status: "timed_out" }
	| { status: "invalid"; error: string };

export interface RecordedDecision extends ApprovalDecision {
	incidentId: string | null;
}

/** The apply-time re-check: whether this run may change anything now, and what it saw. */
export interface ApplyCheck {
	permitted: boolean;
	reason: string;
	health: Health;
	incidentId: string | null;
	checks: PolicyCheck[];
}

/** Runs the pure policy against live health, the open incident's spent budget and the kill switch. */
function decideLive(sql: SqlStorage, runId: string, action: ActionId | null, outcome: DiagnoseOutcome["status"]): { health: Health; incidentId: string | null; decision: ApprovalDecision } {
	const health = readHealth(sql);
	const incidentId = ensureOpenIncident(sql, health);
	const decision = decideApproval(action, {
		outcome,
		health,
		appliedInIncident: incidentId === null ? 0 : countRemediations(sql, incidentId, runId),
		disruptionBudget: DISRUPTION_BUDGET,
		killSwitch: readKillSwitch(sql),
	});
	return { health, incidentId, decision };
}

export function decideNow(sql: SqlStorage, runId: string, action: ActionId | null, outcome: DiagnoseOutcome["status"], nowMs: number): RecordedDecision {
	const { incidentId, decision } = decideLive(sql, runId, action, outcome);
	writeGuardChecks(sql, runId, "decide", incidentId, decision.checks.map(toRow), nowMs);
	return { ...decision, incidentId };
}

export function recordApproval(sql: SqlStorage, runId: string, record: ApprovalRecord, nowMs: number): void {
	const incidentId = ensureOpenIncident(sql, readHealth(sql));
	writeGuardChecks(sql, runId, "approval", incidentId, [{ name: "human_approval", passed: record.status === "approved", detail: describeApproval(record) }], nowMs);
}

/**
 * Checks the policy again against live health, because it can change while a run waits for a
 * human (time of check to time of use), and records every check under the run's "apply" phase.
 * Changes nothing else; applyNow acts on the answer in the same transaction.
 */
function checkApply(sql: SqlStorage, runId: string, action: ActionId, approval: Approval, nowMs: number): ApplyCheck {
	const { health, incidentId, decision } = decideLive(sql, runId, action, "proposed");
	const permitted = incidentId !== null && (decision.verdict === "auto" || (decision.verdict === "require_approval" && approval.kind === "human"));
	const detail =
		decision.verdict === "deny"
			? "the live checks deny the action"
			: approval.kind === "human"
				? `approved by ${approval.by}`
				: decision.verdict === "auto"
					? "the live checks allow it without a human"
					: "the live checks now require a human, and none approved this run";
	writeGuardChecks(sql, runId, "apply", incidentId, [...decision.checks.map(toRow), { name: "permission", passed: permitted, detail }], nowMs);
	return { permitted, reason: permitted ? detail : `${detail}: ${decision.reason}`, health, incidentId, checks: decision.checks };
}

export type ApplyResult =
	| { status: "applied"; actionId: ActionId; incidentId: string; approvedBy: string; appliedAtMs: number; replayed: boolean }
	| { status: "skipped"; actionId: ActionId; reason: string; checks: PolicyCheck[] };

/**
 * Applies the action once per run and moves health to HEALING; verify-healing decides later
 * whether it worked. A run that already applied returns its stored result, so a retried step
 * changes nothing.
 */
export function applyNow(sql: SqlStorage, runId: string, action: ActionId, approval: Approval, nowMs: number): ApplyResult {
	const done = selectRemediation(sql, runId);
	if (done !== null) {
		return { status: "applied", actionId: action, incidentId: done.incidentId, approvedBy: done.approvedBy, appliedAtMs: done.appliedAtMs, replayed: true };
	}
	const check = checkApply(sql, runId, action, approval, nowMs);
	if (!check.permitted || check.incidentId === null) {
		return { status: "skipped", actionId: action, reason: check.reason, checks: check.checks };
	}
	const approvedBy = approval.kind === "human" ? approval.by : "policy";
	insertRemediation(sql, { runId, incidentId: check.incidentId, actionId: action, approvedBy, appliedAtMs: nowMs });
	writeHealth(sql, { status: "HEALING", failureType: check.health.failureType, startedAtMs: nowMs });
	return { status: "applied", actionId: action, incidentId: check.incidentId, approvedBy, appliedAtMs: nowMs, replayed: false };
}

function toRow(check: PolicyCheck): { name: string; passed: boolean; detail: string } {
	return { name: check.name, passed: check.passed, detail: check.reason };
}

function describeApproval(record: ApprovalRecord): string {
	switch (record.status) {
		case "not_needed":
			return "the policy allowed the action without a human";
		case "approved":
			return `approved by ${record.by}`;
		case "rejected":
			return `rejected by ${record.by}; no action`;
		case "timed_out":
			return "no answer before the approval timeout; no action";
		case "invalid":
			return `unreadable approval event (${record.error}); no action`;
	}
}
