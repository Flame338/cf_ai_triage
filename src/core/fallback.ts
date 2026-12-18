import { ACTIONS, type ActionId } from "./actions";
import type { Verdict } from "./chaos";

export type Attempt = 1 | 2;

export const FALLBACK_PHASE = "fallback";
const FALLBACK_PREFIX = "fallback:";
const FALLBACK_KEY_SUFFIX = "-fallback";

export const POISONED_ACTION: ActionId = "rollback_last_deploy";

export function attemptKey(runId: string, attempt: Attempt): string {
	return attempt === 1 ? runId : `${runId}${FALLBACK_KEY_SUFFIX}`;
}

export function attemptPhase(phase: string, attempt: Attempt): string {
	return attempt === 1 ? phase : `${FALLBACK_PREFIX}${phase}`;
}

export function isFallbackPhase(phase: string): boolean {
	return phase === FALLBACK_PHASE || phase.startsWith(FALLBACK_PREFIX);
}

export function unprefixedPhase(phase: string): string {
	return phase.startsWith(FALLBACK_PREFIX) ? phase.slice(FALLBACK_PREFIX.length) : phase;
}

export interface FallbackContext {
	verdict: Verdict;
	source: "kedb" | "llama";
	actionId: ActionId;
	appliedInIncident: number;
	disruptionBudget: number;
}

export interface FallbackPlan {
	kind: "none" | "escalate" | "fallback";
	compensate: boolean;
	reason: string;
}

export function planFallback(context: FallbackContext): FallbackPlan {
	if (context.source !== "kedb") return { kind: "none", compensate: false, reason: "the slow path already ran; a failed fix is left to a human" };
	if (context.verdict !== "failed") return { kind: "none", compensate: false, reason: `the fast-path fix was ${context.verdict}` };
	const left = context.disruptionBudget - context.appliedInIncident;
	if (left <= 0) return { kind: "escalate", compensate: false, reason: `${context.appliedInIncident} of ${context.disruptionBudget} remediations already applied to this incident; a human must take over` };
	const compensate = ACTIONS[context.actionId].reversible;
	return {
		kind: "fallback",
		compensate,
		reason: `${compensate ? `undo ${context.actionId}, then` : `${context.actionId} cannot be undone, so it stays; then`} search and diagnose once more (${left} of ${context.disruptionBudget} remediations left)`,
	};
}
