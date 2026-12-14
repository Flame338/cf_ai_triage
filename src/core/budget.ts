import type { ChatMessage } from "./diagnosis";

// Workers AI pricing for @cf/meta/llama-3.3-70b-instruct-fp8-fast, the chat and diagnosis model.
const NEURONS_PER_INPUT_TOKEN = 26_668 / 1_000_000;
const NEURONS_PER_OUTPUT_TOKEN = 204_805 / 1_000_000;
// Llama tokenizers average about 4 characters a token on English text; 3 over-counts on purpose.
const CHARS_PER_TOKEN = 3;

/** An upper estimate of one call's cost: the whole prompt in, and the full max_tokens out. */
export function estimateNeurons(messages: readonly ChatMessage[], maxOutputTokens: number): number {
	const chars = messages.reduce((sum, m) => sum + m.content.length, 0);
	return Math.ceil(Math.ceil(chars / CHARS_PER_TOKEN) * NEURONS_PER_INPUT_TOKEN + maxOutputTokens * NEURONS_PER_OUTPUT_TOKEN);
}

export const AI_BUDGET_NAME = "budget";
export const AI_BUDGET_EXHAUSTED = "the demo's daily Workers AI budget is spent; AI answers resume at 00:00 UTC, and known-error runs still work";

const DAY_MS = 86_400_000;

export function utcDay(nowMs: number): string {
	return new Date(nowMs).toISOString().slice(0, 10);
}

export function secondsUntilNextUtcDay(nowMs: number): number {
	return Math.max(1, Math.ceil((DAY_MS - (nowMs % DAY_MS)) / 1000));
}

export function charge(used: number, neurons: number, cap: number): { ok: boolean; used: number } {
	return used + neurons > cap ? { ok: false, used } : { ok: true, used: used + neurons };
}
