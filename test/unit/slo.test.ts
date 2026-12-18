import { describe, expect, it } from "vitest";
import type { Health } from "../../src/core/chaos";
import { BURN_RATE_THRESHOLD, decideAutoTriage, evaluateSlo, LONG_WINDOW_MS, SHORT_WINDOW_MS, sliVerdict, TRAFFIC_INTERVAL_MS, withProbe, type Probe, TRAFFIC_MAX_MS, type AutoTriageContext } from "../../src/core/slo";
import type { TargetRequest } from "../../src/core/target-api";

const NOW = 1_000_000;
const GOOD_BODY = JSON.stringify({ sku: "sku-tee", qty: 1, currency: "USD", subtotal: "24.00", discount: "15.00%", total: "20.40" });
const BAD_BODY = JSON.stringify({ sku: "sku-tee", qty: 1, currency: "USD", subtotal: "24.00", discount: "125.00%", total: "-6.00" });

function req(agoMs: number, status: number, responseBody: string | null = status === 200 ? GOOD_BODY : null): TargetRequest {
	return { requestId: `r-${agoMs}`, atMs: NOW - agoMs, route: "GET /price", status, latencyMs: 2, configVersion: 1, source: "public", error: null, stack: null, workerVersion: null, responseBody };
}

const every = (fromAgoMs: number, toAgoMs: number, stepMs: number, make: (ago: number) => TargetRequest) =>
	Array.from({ length: Math.floor((fromAgoMs - toAgoMs) / stepMs) + 1 }, (_, i) => make(fromAgoMs - i * stepMs));

describe("traffic pacing", () => {
	it("stays under the checkout API's PUBLIC_LIMITER of 30 requests a minute per capability token", () => {
		expect(60_000 / TRAFFIC_INTERVAL_MS).toBeLessThanOrEqual(30);
	});

	it("fills the short window with enough events to page, and stops a forgotten tab after at most 100 requests", () => {
		expect(SHORT_WINDOW_MS / TRAFFIC_INTERVAL_MS).toBeGreaterThanOrEqual(4);
		expect(TRAFFIC_MAX_MS / TRAFFIC_INTERVAL_MS).toBeLessThanOrEqual(100);
	});
});

describe("sliVerdict", () => {
	it("counts 5xx and invariant-violating 200s as bad, and ignores client errors and other routes", () => {
		expect(sliVerdict(req(0, 200))).toBe("good");
		expect(sliVerdict(req(0, 500))).toBe("error");
		expect(sliVerdict(req(0, 502))).toBe("error");
		expect(sliVerdict(req(0, 200, BAD_BODY))).toBe("bad_payload");
		expect(sliVerdict(req(0, 400))).toBeNull();
		expect(sliVerdict({ ...req(0, 404), route: "GET /nope" })).toBeNull();
	});
});

describe("evaluateSlo", () => {
	it("stays quiet with no traffic and with healthy traffic", () => {
		expect(evaluateSlo([], NOW)).toMatchObject({ firing: false, short: { events: 0, burnRate: 0 }, long: { events: 0, burnRate: 0 } });
		expect(evaluateSlo(every(59_000, 0, 3_000, (ago) => req(ago, 200)), NOW).firing).toBe(false);
	});

	it("fires when both windows burn at least the threshold", () => {
		const requests = [...every(59_000, 15_000, 3_000, (ago) => req(ago, 200)), ...every(12_000, 0, 3_000, (ago) => req(ago, 500))];
		const slo = evaluateSlo(requests, NOW);
		expect(slo.short).toMatchObject({ events: 5, bad: 5, burnRate: 100 });
		expect(slo.long.burnRate).toBeGreaterThanOrEqual(BURN_RATE_THRESHOLD);
		expect(slo.firing).toBe(true);
	});

	it("fires on a silent 200 OK bug, because the SLI checks payloads too", () => {
		expect(evaluateSlo(every(12_000, 0, 3_000, (ago) => req(ago, 200, BAD_BODY)), NOW).firing).toBe(true);
	});

	it("needs enough events in the short window, so one bad request does not page", () => {
		expect(evaluateSlo([req(1_000, 500), req(4_000, 500)], NOW).firing).toBe(false);
	});

	it("stops firing once the short window is clean, even while the long window still remembers the outage", () => {
		const requests = [...every(59_000, 20_000, 3_000, (ago) => req(ago, 500)), ...every(SHORT_WINDOW_MS - 1, 0, 3_000, (ago) => req(ago, 200))];
		const slo = evaluateSlo(requests, NOW);
		expect(slo.long.burnRate).toBeGreaterThanOrEqual(BURN_RATE_THRESHOLD);
		expect(slo.short.bad).toBe(0);
		expect(slo.firing).toBe(false);
	});

	it("ignores requests outside the long window", () => {
		expect(evaluateSlo(every(LONG_WINDOW_MS + 30_000, LONG_WINDOW_MS + 1, 1_000, (ago) => req(ago, 500)), NOW).long.events).toBe(0);
	});
});

describe("withProbe", () => {
	const probe = (requestId: string | null, status: number): Probe => ({ atMs: NOW - 1_000, status, latencyMs: 4, requestId, verdict: status >= 500 ? "error" : "good" });

	it("does not count a probe twice when the API logged it", () => {
		const logged = [req(1_000, 500)];
		expect(withProbe(logged, probe(logged[0].requestId, 500), "")).toHaveLength(1);
	});

	it("counts a probe the API never logged, so an API that stops recording cannot look healthy", () => {
		const unlogged = withProbe([], probe(null, 500), '{"error":"internal error"}');
		expect(unlogged).toHaveLength(1);
		expect(sliVerdict(unlogged[0])).toBe("error");
		expect(sliVerdict(withProbe([], probe("r-x", 200), BAD_BODY)[0])).toBe("bad_payload");
		expect(sliVerdict(withProbe([], probe("r-y", 200), GOOD_BODY)[0])).toBe("good");
	});
});

describe("decideAutoTriage", () => {
	const degraded: Health = { status: "DEGRADED", failureType: "bad_config_deploy", startedAtMs: NOW - 10_000 };
	const context = (overrides: Partial<AutoTriageContext> = {}): AutoTriageContext => ({
		enabled: true,
		firing: true,
		health: degraded,
		burst: 3,
		claimedBurst: null,
		newestRunAtMs: null,
		...overrides,
	});

	it("starts a run for a firing alert on an open real incident", () => {
		expect(decideAutoTriage(context())).toEqual({ start: true, burst: 3 });
		expect(decideAutoTriage(context({ claimedBurst: 2, newestRunAtMs: NOW - 60_000 }))).toEqual({ start: true, burst: 3 });
	});

	it("never starts while off or quiet", () => {
		expect(decideAutoTriage(context({ enabled: false }))).toEqual({ start: false, reason: "disabled" });
		expect(decideAutoTriage(context({ firing: false }))).toEqual({ start: false, reason: "not_firing" });
	});

	it("needs an open incident on the real checkout API", () => {
		expect(decideAutoTriage(context({ health: { status: "HEALTHY", failureType: null, startedAtMs: NOW } }))).toEqual({ start: false, reason: "no_incident" });
		expect(decideAutoTriage(context({ health: { ...degraded, failureType: "oom_memory_leak" } }))).toEqual({ start: false, reason: "no_incident" });
	});

	it("starts at most one run per incident and never beside a run started since the incident opened", () => {
		expect(decideAutoTriage(context({ claimedBurst: 3 }))).toEqual({ start: false, reason: "already_claimed" });
		expect(decideAutoTriage(context({ newestRunAtMs: degraded.startedAtMs }))).toEqual({ start: false, reason: "run_in_flight" });
	});
});
