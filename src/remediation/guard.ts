import type { ActionId } from "../core/actions";
import { decideApproval, DISRUPTION_BUDGET, type ApprovalDecision, type PolicyCheck } from "../core/policy";
import type { DiagnoseOutcome } from "../core/diagnosis";
import type { Health } from "../core/chaos";
import { countRemediations, insertRemediation, selectRemediation, writeGuardChecks } from "../store/audit";
import { attemptKey, attemptPhase, type Attempt } from "../core/fallback";
import { ensureOpenIncident, readBurstNumber, readHealth, readKillSwitch, writeHealth } from "../store/state";

export type Approval = { kind: "policy" } | { kind: "human"; by: string };

export type ApprovalRecord =
	| { status: "not_needed" }
	| { status: "approved"; by: string }
	| { status: "rejected"; by: string }
	| { status: "timed_out" }
	| { status: "invalid"; error: string };

export interface RecordedDecision extends ApprovalDecision {
	incidentId: string | null;
}

export interface ApplyCheck {
	permitted: boolean;
	reason: string;
	health: Health;
	incidentId: string | null;
	checks: PolicyCheck[];
}

function decideLive(sql: SqlStorage, key: string, action: ActionId | null, outcome: DiagnoseOutcome["status"]): { health: Health; incidentId: string | null; decision: ApprovalDecision } {
	const health = readHealth(sql);
	const incidentId = ensureOpenIncident(sql, health);
	const decision = decideApproval(action, {
		outcome,
		health,
		appliedInIncident: incidentId === null ? 0 : countRemediations(sql, incidentId, key),
		disruptionBudget: DISRUPTION_BUDGET,
		killSwitch: readKillSwitch(sql),
	});
	return { health, incidentId, decision };
}

export function decideNow(sql: SqlStorage, runId: string, action: ActionId | null, outcome: DiagnoseOutcome["status"], nowMs: number, attempt: Attempt = 1): RecordedDecision {
	const { incidentId, decision } = decideLive(sql, attemptKey(runId, attempt), action, outcome);
	writeGuardChecks(sql, runId, attemptPhase("decide", attempt), incidentId, decision.checks.map(toRow), nowMs);
	return { ...decision, incidentId };
}

export function recordApproval(sql: SqlStorage, runId: string, record: ApprovalRecord, nowMs: number, attempt: Attempt = 1): void {
	const incidentId = ensureOpenIncident(sql, readHealth(sql));
	writeGuardChecks(sql, runId, attemptPhase("approval", attempt), incidentId, [{ name: "human_approval", passed: record.status === "approved", detail: describeApproval(record) }], nowMs);
}

function checkApply(sql: SqlStorage, runId: string, action: ActionId, approval: Approval, nowMs: number, attempt: Attempt): ApplyCheck {
	const { health, incidentId, decision } = decideLive(sql, attemptKey(runId, attempt), action, "proposed");
	const permitted = incidentId !== null && (decision.verdict === "auto" || (decision.verdict === "require_approval" && approval.kind === "human"));
	const detail =
		decision.verdict === "deny"
			? "the live checks deny the action"
			: approval.kind === "human"
				? `approved by ${approval.by}`
				: decision.verdict === "auto"
					? "the live checks allow it without a human"
					: "the live checks now require a human, and none approved this run";
	writeGuardChecks(sql, runId, attemptPhase("apply", attempt), incidentId, [...decision.checks.map(toRow), { name: "permission", passed: permitted, detail }], nowMs);
	return { permitted, reason: permitted ? detail : `${detail}: ${decision.reason}`, health, incidentId, checks: decision.checks };
}

export type ApplyResult =
	| { status: "applied"; actionId: ActionId; incidentId: string; approvedBy: string; appliedAtMs: number; fence: number; replayed: boolean }
	| { status: "skipped"; actionId: ActionId; reason: string; checks: PolicyCheck[] };

export function applyNow(sql: SqlStorage, runId: string, action: ActionId, approval: Approval, nowMs: number, attempt: Attempt = 1): ApplyResult {
	const key = attemptKey(runId, attempt);
	const done = selectRemediation(sql, key);
	if (done !== null) {
		return { status: "applied", actionId: action, incidentId: done.incidentId, approvedBy: done.approvedBy, appliedAtMs: done.appliedAtMs, fence: done.fence, replayed: true };
	}
	const check = checkApply(sql, runId, action, approval, nowMs, attempt);
	if (!check.permitted || check.incidentId === null) {
		return { status: "skipped", actionId: action, reason: check.reason, checks: check.checks };
	}
	const approvedBy = approval.kind === "human" ? approval.by : "policy";
	const fence = readBurstNumber(sql);
	insertRemediation(sql, { runId: key, incidentId: check.incidentId, actionId: action, approvedBy, appliedAtMs: nowMs, fence });
	writeHealth(sql, { status: "HEALING", failureType: check.health.failureType, startedAtMs: nowMs });
	return { status: "applied", actionId: action, incidentId: check.incidentId, approvedBy, appliedAtMs: nowMs, fence, replayed: false };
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
