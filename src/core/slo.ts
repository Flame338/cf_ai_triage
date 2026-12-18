import type { Health } from "./chaos";
import { checkPricePayload } from "./invariants";
import { isRealFailureType } from "./real-target";
import type { TargetRequest } from "./target-api";

/** The checkout API promises that 99% of its price requests are good: no 5xx, and a 2xx quote whose payload passes every pricing invariant. */
const SLO_TARGET = 0.99;
export const SHORT_WINDOW_MS = 15_000;
export const LONG_WINDOW_MS = 60_000;
/** Google SRE's page threshold for a 1-hour window, scaled down to a demo: both windows must burn budget at least this fast. */
export const BURN_RATE_THRESHOLD = 14.4;
/** Fewer events than this in the short window is noise, not an outage. */
const MIN_SHORT_WINDOW_EVENTS = 4;
/** One console tick every 3 s keeps a visitor at 20 requests a minute, under PUBLIC_LIMITER's 30. */
export const TRAFFIC_INTERVAL_MS = 3_000;
/** Traffic stops on its own after this long, so a forgotten tab cannot spend the Free plan's daily requests. */
export const TRAFFIC_MAX_MS = 5 * 60_000;

export type SliVerdict = "good" | "error" | "bad_payload";

export interface WindowBurn {
	windowMs: number;
	events: number;
	bad: number;
	/** How many times faster than the SLO allows this window spends the error budget; 0 with no events. */
	burnRate: number;
}

export interface SloStatus {
	target: number;
	threshold: number;
	short: WindowBurn;
	long: WindowBurn;
	firing: boolean;
}

/** One request against the SLI, or null when it is not an SLO event (another route, or a client error the API answered correctly). */
export function sliVerdict(request: Pick<TargetRequest, "route" | "status" | "responseBody">): SliVerdict | null {
	if (request.route !== "GET /price") return null;
	if (request.status >= 500) return "error";
	if (request.status < 200 || request.status >= 300) return null;
	return checkPricePayload(request.responseBody).ok ? "good" : "bad_payload";
}

function burnOver(requests: readonly TargetRequest[], nowMs: number, windowMs: number): WindowBurn {
	let events = 0;
	let bad = 0;
	for (const request of requests) {
		if (request.atMs < nowMs - windowMs || request.atMs > nowMs) continue;
		const verdict = sliVerdict(request);
		if (verdict === null) continue;
		events++;
		if (verdict !== "good") bad++;
	}
	const burnRate = events === 0 ? 0 : bad / events / (1 - SLO_TARGET);
	return { windowMs, events, bad, burnRate: Math.round(burnRate * 10) / 10 };
}

/** Multi-window burn rate: fires only while both windows burn fast, so it pages quickly and stops paging within one short window of recovery. */
export function evaluateSlo(requests: readonly TargetRequest[], nowMs: number): SloStatus {
	const short = burnOver(requests, nowMs, SHORT_WINDOW_MS);
	const long = burnOver(requests, nowMs, LONG_WINDOW_MS);
	const firing = short.events >= MIN_SHORT_WINDOW_EVENTS && short.burnRate >= BURN_RATE_THRESHOLD && long.burnRate >= BURN_RATE_THRESHOLD;
	return { target: SLO_TARGET, threshold: BURN_RATE_THRESHOLD, short, long, firing };
}

/**
 * The probe's own black-box view joined to what the API logged about itself. A probe the log lacks still counts, so an API
 * that stops recording requests (a gray failure: healthy from the inside, failing from the outside) cannot hide an outage.
 */
export function withProbe(logged: readonly TargetRequest[], probe: Probe, responseBody: string): TargetRequest[] {
	if (probe.requestId !== null && logged.some((r) => r.requestId === probe.requestId)) return [...logged];
	const { atMs, status, latencyMs } = probe;
	const requestId = probe.requestId ?? `probe-${atMs}`;
	return [...logged, { requestId, atMs, route: "GET /price", status, latencyMs, configVersion: null, source: "public", error: null, stack: null, workerVersion: null, responseBody }];
}

export interface AutoTriageContext {
	enabled: boolean;
	firing: boolean;
	health: Health;
	/** The incident fence: the burst number the open incident was opened under. */
	burst: number;
	/** The burst an earlier auto-triage already claimed, or null. */
	claimedBurst: number | null;
	/** When this sandbox last started a run, by hand or automatically, or null. */
	newestRunAtMs: number | null;
}

export type AutoTriageDecision =
	| { start: true; burst: number }
	| { start: false; reason: "disabled" | "not_firing" | "no_incident" | "already_claimed" | "run_in_flight" };

/** At most one automatic run per incident: a failed fix waits for a human instead of looping on the AI budget. */
export function decideAutoTriage(context: AutoTriageContext): AutoTriageDecision {
	if (!context.enabled) return { start: false, reason: "disabled" };
	if (!context.firing) return { start: false, reason: "not_firing" };
	const { health } = context;
	if (health.status === "HEALTHY" || !isRealFailureType(health.failureType)) return { start: false, reason: "no_incident" };
	if (context.claimedBurst === context.burst) return { start: false, reason: "already_claimed" };
	if (context.newestRunAtMs !== null && context.newestRunAtMs >= health.startedAtMs) return { start: false, reason: "run_in_flight" };
	return { start: true, burst: context.burst };
}

export interface Probe {
	atMs: number;
	status: number;
	latencyMs: number;
	requestId: string | null;
	/** The SLI verdict, "rate_limited" when PUBLIC_LIMITER refused it, or "other" for an answer the SLO does not count. */
	verdict: SliVerdict | "rate_limited" | "other";
}

export type AutoTriageOutcome =
	| { started: true; runId: string }
	| { started: false; reason: Extract<AutoTriageDecision, { start: false }>["reason"] | "rate_limited" | "workflow_unavailable" };

/** What one console traffic tick, POST /api/traffic, answers. */
export interface TrafficTick {
	probe: Probe;
	slo: SloStatus;
	autoTriage: AutoTriageOutcome;
}
