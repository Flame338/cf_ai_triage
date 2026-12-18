import type { ActionId } from "../core/actions";
import type { Verdict } from "../core/chaos";
import type { EffectReceipt } from "../core/effects";
import { attemptKey, FALLBACK_PHASE, planFallback, POISONED_ACTION, type FallbackPlan } from "../core/fallback";
import { DISRUPTION_BUDGET } from "../core/policy";
import { countRemediations, writeGuardChecks } from "../store/audit";
import { ensureOpenIncident, readHealth } from "../store/state";

export type { Attempt, FallbackPlan } from "../core/fallback";

export type FallbackCommand =
	| ({ kind: "plan" } & FallbackRequest)
	| { kind: "compensation"; actionId: ActionId; receipt: EffectReceipt }
	| { kind: "escalation"; reason: string };

export function fallbackNow(sql: SqlStorage, runId: string, command: FallbackCommand, nowMs: number): FallbackPlan | null {
	switch (command.kind) {
		case "plan":
			return planFallbackNow(sql, runId, command, nowMs);
		case "compensation":
			recordCompensation(sql, runId, command.actionId, command.receipt, nowMs);
			return null;
		case "escalation":
			recordEscalation(sql, runId, command.reason, nowMs);
			return null;
	}
}

export interface FallbackRequest {
	verdict: Verdict;
	knownErrorId: string | null;
	actionId: ActionId;
}

function planFallbackNow(sql: SqlStorage, runId: string, request: FallbackRequest, nowMs: number): FallbackPlan {
	const health = readHealth(sql);
	const incidentId = ensureOpenIncident(sql, health);
	const plan = planFallback({
		verdict: request.verdict,
		source: request.knownErrorId === null ? "llama" : "kedb",
		actionId: request.actionId,
		appliedInIncident: incidentId === null ? 0 : countRemediations(sql, incidentId, attemptKey(runId, 2)),
		disruptionBudget: DISRUPTION_BUDGET,
	});
	if (plan.kind === "none") return plan;
	writeGuardChecks(
		sql,
		runId,
		FALLBACK_PHASE,
		incidentId,
		[
			{ name: "kedb_demoted", passed: true, detail: `known error ${request.knownErrorId ?? "(unknown)"} proposed ${request.actionId}, which failed verification; it is off the fast path` },
			{ name: "slow_path_fallback", passed: plan.kind === "fallback", detail: plan.kind === "fallback" ? plan.reason : `no second attempt: ${plan.reason}` },
		],
		nowMs,
	);
	return plan;
}

function recordCompensation(sql: SqlStorage, runId: string, actionId: ActionId, receipt: EffectReceipt, nowMs: number): void {
	writeGuardChecks(
		sql,
		runId,
		FALLBACK_PHASE,
		ensureOpenIncident(sql, readHealth(sql)),
		[{ name: "compensation", passed: receipt.status === "performed", detail: receipt.status === "performed" ? `undid ${actionId} (${receipt.key})` : `${actionId} left in place: ${receipt.reason}` }],
		nowMs,
	);
}

function recordEscalation(sql: SqlStorage, runId: string, reason: string, nowMs: number): void {
	writeGuardChecks(sql, runId, FALLBACK_PHASE, ensureOpenIncident(sql, readHealth(sql)), [{ name: "escalated_to_human", passed: false, detail: reason }], nowMs);
}

export function poisonKnownError(sql: SqlStorage, id: string, nowMs: number): "poisoned" | "not_found" | "not_active" | "already_poisoned" {
	const rows = sql.exec<{ status: string; action_id: string }>("SELECT status, action_id FROM known_errors WHERE id = ?", id).toArray();
	if (rows.length === 0) return "not_found";
	if (rows[0].status !== "active") return "not_active";
	if (rows[0].action_id === POISONED_ACTION) return "already_poisoned";
	sql.exec("UPDATE known_errors SET action_id = ?, updated_at = ? WHERE id = ?", POISONED_ACTION, nowMs, id);
	return "poisoned";
}
