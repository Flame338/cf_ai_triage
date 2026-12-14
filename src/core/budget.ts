/**
 * The Workers AI daily budget, counted in estimated neurons. Both models are
 * @cf/meta/llama-3.3-70b-instruct-fp8-fast: about 0.027 neurons per input token and 0.205 per output token.
 * A chat or diagnosis prompt stays under 3,000 input tokens and 512 output tokens, so one call costs at most
 * about 185 neurons; each is charged 200 before it runs.
 */
export const AI_CALL_NEURONS = 200;
/** The singleton Durable Object name that holds the count. */
export const AI_BUDGET_NAME = "budget";
export const AI_BUDGET_EXHAUSTED = "the demo's daily Workers AI budget is spent; AI answers resume at 00:00 UTC, and known-error runs still work";

const DAY_MS = 86_400_000;

/** The UTC day a call is charged to, as YYYY-MM-DD. */
export function utcDay(nowMs: number): string {
	return new Date(nowMs).toISOString().slice(0, 10);
}

/** Whole seconds until the next UTC midnight, at least 1: the Retry-After of a shed AI call. */
export function secondsUntilNextUtcDay(nowMs: number): number {
	return Math.max(1, Math.ceil((DAY_MS - (nowMs % DAY_MS)) / 1000));
}

/** Charges `neurons` against `cap` if they fit. A refused call charges nothing. */
export function charge(used: number, neurons: number, cap: number): { ok: boolean; used: number } {
	return used + neurons > cap ? { ok: false, used } : { ok: true, used: used + neurons };
}
