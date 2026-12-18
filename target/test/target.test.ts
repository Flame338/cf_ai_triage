import { createExecutionContext, env, runDurableObjectAlarm, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { priceRequest, TARGET_HEADERS } from "../../src/core/target-api";
import TargetEntrypoint from "../src/index";

const api = new TargetEntrypoint(createExecutionContext(), env);

const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";

async function burst(sandbox: string, n = 4): Promise<number[]> {
	const statuses: number[] = [];
	for (let i = 0; i < n; i++) {
		const response = await api.handle(sandbox, priceRequest(i));
		await response.body?.cancel();
		statuses.push(response.status);
	}
	return statuses;
}

const object = (sandbox: string) => env.TARGET_OBJECTS.getByName(`sandbox:${sandbox}`);

describe("checkout API", () => {
	it("prices on config v1", async () => {
		const response = await api.handle(A, priceRequest(0));
		expect(response.status).toBe(200);
		expect(response.headers.get(TARGET_HEADERS.configVersion)).toBe("1");
		expect(response.headers.get(TARGET_HEADERS.requestId)).toMatch(/^[0-9a-f-]{36}$/);
		expect(await response.json()).toEqual({ sku: "sku-tee", qty: 1, currency: "USD", subtotal: "24.00", discount: "15.00%", total: "20.40" });
	});

	it("throws a real TypeError on config v2, answers 500, and records each error with the config version", async () => {
		const sandbox = "00000000-0000-4000-8000-000000000001";
		const since = Date.now();
		expect(await object(sandbox).deploy(2, 1)).toMatchObject({ status: "deployed", version: 2 });
		expect(await burst(sandbox)).toEqual([500, 500, 500, 500]);
		const errors = await object(sandbox).recentErrors(since);
		expect(errors).toHaveLength(4);
		expect(errors[0]).toMatchObject({ route: "GET /price", message: "TypeError: config.discount.toFixed is not a function", configVersion: 2 });
		expect(await object(sandbox).stats(since)).toEqual({ requests: 4, errors5xx: 4 });
	});

	it("rolls back once per key, and has nothing to roll back below the first deploy", async () => {
		const sandbox = "00000000-0000-4000-8000-000000000002";
		await object(sandbox).deploy(2, 1);
		const first = await object(sandbox).rollback("run-1/rollback_config", 1);
		expect(first).toMatchObject({ status: "rolled_back", fromVersion: 2, toVersion: 1 });
		expect(await object(sandbox).rollback("run-1/rollback_config", 1)).toEqual(first);
		expect(await object(sandbox).rollback("run-2/rollback_config", 1)).toEqual({ status: "nothing_to_roll_back", activeVersion: 1 });
		const since = Date.now();
		expect(await burst(sandbox)).toEqual([200, 200, 200, 200]);
		expect(await object(sandbox).stats(since)).toEqual({ requests: 4, errors5xx: 0 });
	});

	it("rolls back onto a version that is still broken when v2 was pushed twice", async () => {
		const sandbox = "00000000-0000-4000-8000-000000000003";
		await object(sandbox).deploy(2, 1);
		await object(sandbox).deploy(2, 1);
		expect(await object(sandbox).rollback("k", 1)).toMatchObject({ status: "rolled_back", fromVersion: 2, toVersion: 2 });
		expect(await burst(sandbox, 1)).toEqual([500]);
	});

	it("keeps each sandbox's config apart", async () => {
		await object(A).deploy(2, 1);
		expect(await burst(A, 1)).toEqual([500]);
		expect(await burst(B, 1)).toEqual([200]);
	});

	it("answers 404 off the price route and 400 for an unknown sku, and counts neither as a 5xx", async () => {
		const sandbox = "00000000-0000-4000-8000-000000000004";
		const since = Date.now();
		expect((await api.handle(sandbox, new Request("https://checkout.internal/admin"))).status).toBe(404);
		expect((await api.handle(sandbox, new Request("https://checkout.internal/price?sku=sku-none"))).status).toBe(400);
		expect(await object(sandbox).stats(since)).toEqual({ requests: 2, errors5xx: 0 });
	});

	it("records each request with what a caller needs to match it: id, route, status, config version, source and stack", async () => {
		const sandbox = "00000000-0000-4000-8000-000000000006";
		const since = Date.now();
		await object(sandbox).deploy(2, 1);
		const response = await api.handle(sandbox, priceRequest(0));
		expect(await response.json()).toMatchObject({ error: "internal error", message: "TypeError: config.discount.toFixed is not a function" });
		const [record] = await object(sandbox).recentRequests(since);
		expect(record).toMatchObject({ requestId: response.headers.get(TARGET_HEADERS.requestId), route: "GET /price", status: 500, configVersion: 2, source: "triage" });
		expect(record.stack).toContain("TypeError");
	});

	it("serves a sandbox on its public capability URL, and nothing else on the public address", async () => {
		const sandbox = "00000000-0000-4000-8000-000000000007";
		const token = await api.capabilityToken(sandbox);
		expect(token).toMatch(/^[0-9a-f]{32}$/);
		expect(await api.capabilityToken(sandbox)).toBe(token);

		const ok = await SELF.fetch(`https://target.test/p/${token}/price?sku=sku-tee&qty=1`);
		expect(ok.status).toBe(200);
		expect(ok.headers.get("Access-Control-Allow-Origin")).toBe("*");
		expect(ok.headers.get("Access-Control-Expose-Headers")).toContain(TARGET_HEADERS.requestId);
		await object(sandbox).deploy(2, 1);
		const broken = await SELF.fetch(`https://target.test/p/${token}/price?sku=sku-tee&qty=1`);
		expect(broken.status).toBe(500);
		const [, record] = await object(sandbox).recentRequests(0);
		expect(record).toMatchObject({ requestId: broken.headers.get(TARGET_HEADERS.requestId), source: "public" });

		expect((await SELF.fetch(`https://target.test/p/${"0".repeat(32)}/price`)).status).toBe(404);
		expect((await SELF.fetch("https://target.test/p/not-a-token/price")).status).toBe(404);
		expect((await SELF.fetch("https://target.test/price?sku=sku-tee", { headers: { "X-Triage-Sandbox": sandbox } })).status).toBe(404);
		expect((await SELF.fetch(`https://target.test/p/${token}/price`, { method: "POST" })).status).toBe(404);
		const preflight = await SELF.fetch(`https://target.test/p/${token}/price`, { method: "OPTIONS" });
		expect(preflight.status).toBe(204);
		expect(preflight.headers.get("Access-Control-Allow-Methods")).toContain("GET");
	});

	it("forgets a sandbox a day after its last call, and starts again on v1", async () => {
		const sandbox = "00000000-0000-4000-8000-000000000005";
		await object(sandbox).deploy(2, 1);
		expect(await runDurableObjectAlarm(object(sandbox))).toBe(true);
		expect(await object(sandbox).activeConfig()).toMatchObject({ version: 1 });
		expect(await object(sandbox).recentErrors(0)).toEqual([]);
	});

	it("poisons price_cache for real 500s on v1, purges idempotently by effect key, and enforces fencing", async () => {
		const sandbox = "00000000-0000-4000-8000-000000000008";
		const since = Date.now();
		expect(await burst(sandbox)).toEqual([200, 200, 200, 200]);

		expect(await api.poisonCache(sandbox, 1)).toMatchObject({ status: "poisoned", poisonedRows: 4 });
		expect(await burst(sandbox)).toEqual([500, 500, 500, 500]);
		const errors = await api.recentErrors(sandbox, since);
		expect(errors).toHaveLength(4);
		expect(errors[0]).toMatchObject({ route: "GET /price", configVersion: 1 });
		expect(errors[0].message).toContain("SyntaxError: corrupt price_cache entry for sku-");

		const first = await api.purgeCache(sandbox, "run-1/purge_price_cache", 1);
		expect(first).toMatchObject({ status: "purged", clearedRows: 4 });
		expect(await burst(sandbox)).toEqual([200, 200, 200, 200]);
		expect(await api.purgeCache(sandbox, "run-1/purge_price_cache", 1)).toEqual(first);
		expect(await api.purgeCache(sandbox, "run-2/purge_price_cache", 1)).toMatchObject({ status: "purged", clearedRows: 4 });

		expect(await api.reset(sandbox, 2)).toMatchObject({ status: "reset", version: 1 });
		expect(await api.poisonCache(sandbox, 3)).toMatchObject({ status: "poisoned", poisonedRows: 4 });
		expect(await api.purgeCache(sandbox, "run-stale/purge_price_cache", 1)).toEqual({ status: "superseded" });
		expect(await burst(sandbox, 1)).toEqual([500]);

		expect(await api.reset(sandbox, 4)).toMatchObject({ status: "reset", version: 1, clearedCacheRows: 4 });
		expect(await burst(sandbox)).toEqual([200, 200, 200, 200]);
	});

	it("cascades 502s when upstream discounts breaks, mitigates idempotently with circuit breaker fallback, and resets both Workers under one fence", async () => {
		const sandbox = "00000000-0000-4000-8000-000000000009";
		const warm = await api.handle(sandbox, priceRequest(0));
		expect(warm.status).toBe(200);
		expect(warm.headers.get(TARGET_HEADERS.pricingMode)).toBe("live");
		expect(await warm.json()).toEqual({ sku: "sku-tee", qty: 1, currency: "USD", subtotal: "24.00", discount: "15.00%", total: "20.40" });

		const since = Date.now();
		expect(await api.breakUpstream(sandbox, 1)).toMatchObject({ status: "broken" });
		const failed = await api.handle(sandbox, priceRequest(0));
		expect(failed.status).toBe(502);
		expect(await failed.json()).toMatchObject({ error: "bad gateway", upstream: "discounts", upstreamStatus: 503 });

		const errors = await api.recentErrors(sandbox, since);
		expect(errors).toHaveLength(1);
		expect(errors[0]).toMatchObject({ route: "GET /price", configVersion: 1 });
		expect(errors[0].message).toContain("UpstreamError: upstream discounts returned 503 (upstream discounts store unavailable)");

		const failedId = failed.headers.get(TARGET_HEADERS.requestId);
		const reqRecord = (await api.recentRequests(sandbox, since)).find((r) => r.requestId === failedId);
		expect(reqRecord).toMatchObject({ status: 502, upstreamService: "discounts", upstreamStatus: 503 });
		expect(typeof reqRecord?.upstreamLatencyMs).toBe("number");

		const opened = await api.enableCircuitBreaker(sandbox, "run-1/enable_discounts_circuit_breaker", 1);
		expect(opened).toMatchObject({ status: "opened", mode: "fallback" });
		expect(await api.enableCircuitBreaker(sandbox, "run-1/enable_discounts_circuit_breaker", 1)).toEqual(opened);

		const fallback = await api.handle(sandbox, priceRequest(0));
		expect(fallback.status).toBe(200);
		expect(fallback.headers.get(TARGET_HEADERS.pricingMode)).toBe("fallback");
		expect(await fallback.json()).toEqual({ sku: "sku-tee", qty: 1, currency: "USD", subtotal: "24.00", discount: "0.00%", total: "24.00", fallback: true });
		expect(await env.DISCOUNTS.health(sandbox)).toEqual({ service: "discounts", status: "outage" });

		expect(await api.reset(sandbox, 2)).toMatchObject({ status: "reset", version: 1 });
		expect(await env.DISCOUNTS.health(sandbox)).toEqual({ service: "discounts", status: "healthy" });
		const live = await api.handle(sandbox, priceRequest(0));
		expect(live.status).toBe(200);
		expect(live.headers.get(TARGET_HEADERS.pricingMode)).toBe("live");
		expect(await live.json()).toEqual({ sku: "sku-tee", qty: 1, currency: "USD", subtotal: "24.00", discount: "15.00%", total: "20.40" });

		expect(await api.breakUpstream(sandbox, 3)).toMatchObject({ status: "broken" });
		expect(await api.enableCircuitBreaker(sandbox, "run-stale/enable_discounts_circuit_breaker", 1)).toEqual({ status: "superseded" });
		expect(await burst(sandbox, 1)).toEqual([502]);
	});

	it("returns 200 OK with negative totals on config v3 across warm cache hits, records responseBody with zero 5xx, and heals on rollback", async () => {
		const sandbox = "00000000-0000-4000-8000-000000000010";
		const since = Date.now();
		expect(await object(sandbox).deploy(3, 1)).toMatchObject({ status: "deployed", version: 3 });

		const first = await api.handle(sandbox, priceRequest(0));
		expect(first.status).toBe(200);
		expect(first.headers.get(TARGET_HEADERS.configVersion)).toBe("3");
		expect(await first.json()).toEqual({ sku: "sku-tee", qty: 1, currency: "USD", subtotal: "24.00", discount: "125.00%", total: "-6.00" });

		const second = await api.handle(sandbox, priceRequest(0));
		expect(second.status).toBe(200);
		expect(await second.json()).toEqual({ sku: "sku-tee", qty: 1, currency: "USD", subtotal: "24.00", discount: "125.00%", total: "-6.00" });

		expect(await object(sandbox).stats(since)).toEqual({ requests: 2, errors5xx: 0 });
		expect(await object(sandbox).recentErrors(since)).toEqual([]);
		const recorded = await object(sandbox).recentRequests(since);
		expect(recorded).toHaveLength(2);
		expect(recorded[0].responseBody).toBe(JSON.stringify({ sku: "sku-tee", qty: 1, currency: "USD", subtotal: "24.00", discount: "125.00%", total: "-6.00" }));

		expect(await object(sandbox).rollback("run-v3/rollback_config", 1)).toMatchObject({ status: "rolled_back", fromVersion: 3, toVersion: 1 });
		const healed = await api.handle(sandbox, priceRequest(0));
		expect(healed.status).toBe(200);
		expect(await healed.json()).toEqual({ sku: "sku-tee", qty: 1, currency: "USD", subtotal: "24.00", discount: "15.00%", total: "20.40" });
	});

	it("inspects active/rollback deploys, valid and corrupt price_cache rows, and circuit breaker state", async () => {
		const sandbox = "00000000-0000-4000-8000-000000000011";
		const initial = await api.inspectState(sandbox);
		expect(initial.activeDeploy.version).toBe(1);
		expect(initial.rollbackDeploy).toBeNull();
		expect(initial.cacheRows).toBe(0);
		expect(initial.corruptCacheRows).toBe(0);
		expect(initial.circuitBreakerOpen).toBe(false);

		expect((await api.handle(sandbox, priceRequest(0))).status).toBe(200);
		expect((await api.inspectState(sandbox)).cacheRows).toBe(1);
		expect((await api.inspectState(sandbox)).corruptCacheRows).toBe(0);

		await api.deploy(sandbox, 2, 1);
		const onV2 = await api.inspectState(sandbox);
		expect(onV2.activeDeploy.version).toBe(2);
		expect(onV2.rollbackDeploy?.version).toBe(1);
		expect(JSON.parse(onV2.activeDeploy.config)).toMatchObject({ discount: "15%" });

		await api.deploy(sandbox, 3, 2);
		const onV3 = await api.inspectState(sandbox);
		expect(onV3.activeDeploy.version).toBe(3);
		expect(onV3.rollbackDeploy?.version).toBe(2);
		expect(JSON.parse(onV3.activeDeploy.config)).toMatchObject({ promoDiscountPct: 110 });

		await api.poisonCache(sandbox, 3);
		const poisoned = await api.inspectState(sandbox);
		expect(poisoned.cacheRows).toBeGreaterThanOrEqual(4);
		expect(poisoned.corruptCacheRows).toBe(4);

		await api.enableCircuitBreaker(sandbox, "inspect-breaker", 4);
		expect((await api.inspectState(sandbox)).circuitBreakerOpen).toBe(true);

		await api.rollback(sandbox, "inspect-rb-3", 5);
		await api.rollback(sandbox, "inspect-rb-2", 6);
		const rolledBack = await api.inspectState(sandbox);
		expect(rolledBack.activeDeploy.version).toBe(1);
		expect(rolledBack.rollbackDeploy).toBeNull();
	});
});
