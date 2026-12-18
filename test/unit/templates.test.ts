import { describe, expect, it } from "vitest";
import { buildBurst } from "../../src/core/chaos";
import { summarizeTelemetry } from "../../src/core/diagnosis";
import { SIMULATED_FAILURE_TYPES } from "../../src/core/seed";
import { matchTemplates, overlap, templateOf, templateSet } from "../../src/core/templates";

const NOW = Date.UTC(2026, 11, 13);
const BURSTS = 100;

function burstTemplates(failureType: (typeof SIMULATED_FAILURE_TYPES)[number], burst: number): string[] {
	return templateSet(buildBurst(failureType, burst, NOW).map((d) => d.body));
}

describe("templateOf", () => {
	it("replaces timestamps, numbers with units, IPs, and service and pod names", () => {
		expect(templateOf("2026-12-13T10:00:00.000Z ERROR orders-api: timeout acquiring connection from pool after 12000ms (active=32, idle=0, waiting=140)")).toBe(
			"ERROR <*>: timeout acquiring connection from pool after <*> (active=<*>, idle=<*>, waiting=<*>)",
		);
		expect(templateOf("2026-12-13T10:00:00.000Z ERROR nginx: upstream prematurely closed connection while reading response header from upstream, client: 10.0.7.31")).toBe(
			"ERROR nginx: upstream prematurely closed connection while reading response header from upstream, client: <*>",
		);
		expect(templateOf("2026-12-13T10:00:00.000Z ERROR kubelet: container image-resizer in pod image-resizer-412x terminated, reason OOMKilled, exit code 137")).toBe(
			"ERROR kubelet: container <*> in pod <*> terminated, reason OOMKilled, exit code <*>",
		);
		expect(templateOf("2026-12-13T10:00:00.000Z WARN session-svc: heap used 1990MB of 2048MB after GC, reclaimed only 3MB at 2026-12-13T09:59:58Z")).toBe(
			"WARN <*>: heap used <*> of <*> after GC, reclaimed only <*> at <*>",
		);
	});

	it("gives the same template for every service a line rotates through", () => {
		const bodies = ["orders-api", "billing-worker", "accounts-api"].map((s) => `2026-12-13T10:00:00.000Z WARN ${s}: connection pool saturated, 71% of requests waited more than 1s for a connection`);
		expect(templateSet(bodies)).toHaveLength(1);
	});

	it("skips lines below WARN", () => {
		expect(templateOf("2026-12-13T10:00:00.000Z INFO orders-api: GET /v1/orders 200 12ms")).toBeNull();
	});
});

describe("template-set matching over consecutive PCG32 bursts", () => {
	const entries = SIMULATED_FAILURE_TYPES.map((failureType) => ({ id: failureType, templates: burstTemplates(failureType, 1) }));

	it.each(SIMULATED_FAILURE_TYPES)("recalls %s in every one of 100 bursts and never matches another failure", (failureType) => {
		let recalled = 0;
		let crossMatches = 0;
		for (let burst = 2; burst < 2 + BURSTS; burst++) {
			const match = matchTemplates(burstTemplates(failureType, burst), entries);
			if (match.hit && match.entry.id === failureType) recalled++;
			if (match.hit && match.entry.id !== failureType) crossMatches++;
		}
		expect(recalled).toBe(BURSTS);
		expect(crossMatches).toBe(0);
	});

	it("shares no template between bursts of different failures", () => {
		for (const a of SIMULATED_FAILURE_TYPES) {
			for (const b of SIMULATED_FAILURE_TYPES) {
				if (a === b) continue;
				for (let burst = 1; burst <= BURSTS; burst++) {
					expect(overlap(burstTemplates(a, burst), burstTemplates(b, burst)).jaccard).toBe(0);
				}
			}
		}
	});

	it("needs overlap matching: exact whole-set equality misses bursts that dropped a template", () => {
		let exactMisses = 0;
		for (const failureType of SIMULATED_FAILURE_TYPES) {
			const full = new Set<string>();
			const sets = Array.from({ length: BURSTS }, (_, i) => burstTemplates(failureType, i + 2));
			for (const set of sets) for (const t of set) full.add(t);
			exactMisses += sets.filter((set) => set.length !== full.size).length;
		}
		expect(exactMisses).toBeGreaterThan(0);
	});

	it("fingerprints the whole incident, not just the 12 sampled lines", () => {
		let samplesShort = 0;
		for (let burst = 2; burst < 2 + BURSTS; burst++) {
			const docs = buildBurst("upstream_502_cascade", burst, NOW);
			const telemetry = summarizeTelemetry({ status: "DEGRADED", failureType: "upstream_502_cascade", startedAtMs: NOW }, docs);
			expect(telemetry.templates).toEqual(templateSet(docs.map((d) => d.body)));
			if (templateSet(telemetry.samples.map((s) => `${NOW} WARN ${s}`)).length < telemetry.templates.length) samplesShort++;
		}
		expect(samplesShort).toBeGreaterThan(0);
	});

	it("misses on a tie for the top match", () => {
		const templates = burstTemplates("db_pool_exhaustion", 2);
		const match = matchTemplates(templates, [
			{ id: "a", templates },
			{ id: "b", templates },
		]);
		expect(match).toMatchObject({ hit: false, reason: "a and b tie for the top match" });
	});

	it("collapses corrupted_price_cache across SKUs to one template disjoint from bad_config_deploy", () => {
		const badConfig = templateSet(["2026-12-18T00:00:00.000Z ERROR GET /price failed: TypeError: config.discount.toFixed is not a function (config v2)"]);
		const badCache = templateSet(
			["sku-tee", "sku-mug", "sku-cap", "sku-pin"].map(
				(sku) => `2026-12-18T00:00:00.000Z ERROR GET /price failed: SyntaxError: corrupt price_cache entry for ${sku}: Expected property name or '}' in JSON at position 37 (config v1)`,
			),
		);
		expect(badCache).toHaveLength(1);
		expect(overlap(badConfig, badCache)).toEqual({ jaccard: 0, containment: 0 });
	});

	it("collapses upstream_discounts_outage across latencies to one template disjoint from all other failures", () => {
		const badConfig = templateSet(["2026-12-18T00:00:00.000Z ERROR GET /price failed: TypeError: config.discount.toFixed is not a function (config v2)"]);
		const badCache = templateSet([
			"2026-12-18T00:00:00.000Z ERROR GET /price failed: SyntaxError: corrupt price_cache entry for sku-tee: Expected property name or '}' in JSON at position 37 (config v1)",
		]);
		const upstreamOutage = templateSet([
			"2026-12-18T00:00:00.000Z ERROR GET /price failed: UpstreamError: upstream discounts returned 503 (upstream discounts store unavailable) in 4ms (config v1)",
			"2026-12-18T00:00:01.000Z ERROR GET /price failed: UpstreamError: upstream discounts returned 503 (upstream discounts store unavailable) in 29ms (config v1)",
		]);
		expect(upstreamOutage).toHaveLength(1);
		expect(overlap(upstreamOutage, badConfig)).toEqual({ jaccard: 0, containment: 0 });
		expect(overlap(upstreamOutage, badCache)).toEqual({ jaccard: 0, containment: 0 });
		for (const sim of SIMULATED_FAILURE_TYPES) {
			expect(overlap(upstreamOutage, burstTemplates(sim, 1))).toEqual({ jaccard: 0, containment: 0 });
		}
	});

	it("collapses silent_pricing_bug across SKUs and amounts to one template disjoint from all other failures", () => {
		const badConfig = templateSet(["2026-12-18T00:00:00.000Z ERROR GET /price failed: TypeError: config.discount.toFixed is not a function (config v2)"]);
		const badCache = templateSet([
			"2026-12-18T00:00:00.000Z ERROR GET /price failed: SyntaxError: corrupt price_cache entry for sku-tee: Expected property name or '}' in JSON at position 37 (config v1)",
		]);
		const upstreamOutage = templateSet([
			"2026-12-18T00:00:00.000Z ERROR GET /price failed: UpstreamError: upstream discounts returned 503 (upstream discounts store unavailable) in 4ms (config v1)",
		]);
		const silentBug = templateSet([
			"2026-12-18T00:00:00.000Z ERROR GET /price failed: InvariantError: HTTP 200 payload violated pricing invariants [discount_out_of_range, total_negative] (subtotal=24.00, discount=125.00%, total=-6.00) (config v3)",
			"2026-12-18T00:00:01.000Z ERROR GET /price failed: InvariantError: HTTP 200 payload violated pricing invariants [discount_out_of_range, total_negative] (subtotal=29.00, discount=125.00%, total=-7.25) (config v3)",
			"2026-12-18T00:00:02.000Z ERROR GET /price failed: InvariantError: HTTP 200 payload violated pricing invariants [discount_out_of_range, total_negative] (subtotal=12.75, discount=125.00%, total=-3.19) (config v3)",
		]);
		expect(silentBug).toHaveLength(1);
		expect(overlap(silentBug, badConfig)).toEqual({ jaccard: 0, containment: 0 });
		expect(overlap(silentBug, badCache)).toEqual({ jaccard: 0, containment: 0 });
		expect(overlap(silentBug, upstreamOutage)).toEqual({ jaccard: 0, containment: 0 });
		for (const sim of SIMULATED_FAILURE_TYPES) {
			expect(overlap(silentBug, burstTemplates(sim, 1))).toEqual({ jaccard: 0, containment: 0 });
		}
	});
});
