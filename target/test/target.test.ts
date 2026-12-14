import { env, runDurableObjectAlarm, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { priceRequest } from "../../src/core/target-api";

const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";

async function burst(sandbox: string, n = 4): Promise<number[]> {
	const statuses: number[] = [];
	for (let i = 0; i < n; i++) {
		const response = await SELF.fetch(priceRequest(sandbox, i));
		await response.body?.cancel();
		statuses.push(response.status);
	}
	return statuses;
}

const object = (sandbox: string) => env.TARGET_OBJECTS.getByName(`sandbox:${sandbox}`);

describe("checkout API", () => {
	it("prices on config v1", async () => {
		const response = await SELF.fetch(priceRequest(A, 0));
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ sku: "sku-tee", qty: 1, currency: "USD", subtotal: "24.00", discount: "15.00%", total: "20.40" });
	});

	it("throws a real TypeError on config v2, answers 500, and records each error with the config version", async () => {
		const sandbox = "00000000-0000-4000-8000-000000000001";
		const since = Date.now();
		const { version } = await object(sandbox).deploy(2);
		expect(version).toBe(2);
		expect(await burst(sandbox)).toEqual([500, 500, 500, 500]);
		const errors = await object(sandbox).recentErrors(since);
		expect(errors).toHaveLength(4);
		expect(errors[0]).toMatchObject({ route: "GET /price", message: "TypeError: config.discount.toFixed is not a function", configVersion: 2 });
		expect(await object(sandbox).stats(since)).toEqual({ requests: 4, errors5xx: 4 });
	});

	it("rolls back once per key, and has nothing to roll back below the first deploy", async () => {
		const sandbox = "00000000-0000-4000-8000-000000000002";
		await object(sandbox).deploy(2);
		const first = await object(sandbox).rollback("run-1/rollback_config");
		expect(first).toMatchObject({ status: "rolled_back", fromVersion: 2, toVersion: 1 });
		expect(await object(sandbox).rollback("run-1/rollback_config")).toEqual(first);
		expect(await object(sandbox).rollback("run-2/rollback_config")).toEqual({ status: "nothing_to_roll_back", activeVersion: 1 });
		const since = Date.now();
		expect(await burst(sandbox)).toEqual([200, 200, 200, 200]);
		expect(await object(sandbox).stats(since)).toEqual({ requests: 4, errors5xx: 0 });
	});

	it("rolls back onto a version that is still broken when v2 was pushed twice", async () => {
		const sandbox = "00000000-0000-4000-8000-000000000003";
		await object(sandbox).deploy(2);
		await object(sandbox).deploy(2);
		expect(await object(sandbox).rollback("k")).toMatchObject({ status: "rolled_back", fromVersion: 2, toVersion: 2 });
		expect(await burst(sandbox, 1)).toEqual([500]);
	});

	it("keeps each sandbox's config apart", async () => {
		await object(A).deploy(2);
		expect(await burst(A, 1)).toEqual([500]);
		expect(await burst(B, 1)).toEqual([200]);
	});

	it("answers 400 without a sandbox and 404 off the price route, and counts neither as a 5xx", async () => {
		expect((await SELF.fetch("https://checkout.internal/price?sku=sku-tee")).status).toBe(400);
		const sandbox = "00000000-0000-4000-8000-000000000004";
		const since = Date.now();
		const response = await SELF.fetch(new Request("https://checkout.internal/admin", { headers: { "X-Triage-Sandbox": sandbox } }));
		expect(response.status).toBe(404);
		const bad = await SELF.fetch(new Request("https://checkout.internal/price?sku=sku-none", { headers: { "X-Triage-Sandbox": sandbox } }));
		expect(bad.status).toBe(400);
		expect(await object(sandbox).stats(since)).toEqual({ requests: 2, errors5xx: 0 });
	});

	it("forgets a sandbox a day after its last call, and starts again on v1", async () => {
		const sandbox = "00000000-0000-4000-8000-000000000005";
		await object(sandbox).deploy(2);
		expect(await runDurableObjectAlarm(object(sandbox))).toBe(true);
		expect(await object(sandbox).activeConfig()).toMatchObject({ version: 1 });
		expect(await object(sandbox).recentErrors(0)).toEqual([]);
	});
});
