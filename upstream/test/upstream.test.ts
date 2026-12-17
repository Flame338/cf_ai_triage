import { createExecutionContext, env, runDurableObjectAlarm, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import DiscountsEntrypoint from "../src/index";

const api = new DiscountsEntrypoint(createExecutionContext(), env);

const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";

const object = (sandbox: string) => env.DISCOUNTS_OBJECTS.getByName(`sandbox:${sandbox}`);

describe("upstream discounts Worker", () => {
	it("serves healthy live discounts by default and exposes /health", async () => {
		const res = await SELF.fetch("https://discounts.internal/health");
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ service: "discounts", status: "ok" });
		expect((await SELF.fetch("https://discounts.internal/unknown")).status).toBe(404);

		expect(await api.health(A)).toEqual({ service: "discounts", status: "healthy" });
		expect(await api.quote(A, "sku-tee")).toMatchObject({ ok: true, service: "discounts", status: 200, discount: 15 });
	});

	it("breaks and resets per sandbox with monotonic fencing", async () => {
		const sandbox = "00000000-0000-4000-8000-000000000011";
		expect(await api.break(sandbox, 2)).toMatchObject({ status: "broken" });
		expect(await api.health(sandbox)).toEqual({ service: "discounts", status: "outage" });
		expect(await api.quote(sandbox, "sku-tee")).toMatchObject({ ok: false, service: "discounts", status: 503, error: "upstream discounts store unavailable" });

		// Other sandboxes stay healthy (bulkhead isolation).
		expect(await api.quote(B, "sku-tee")).toMatchObject({ ok: true, status: 200, discount: 15 });

		// Stale fence is rejected.
		expect(await api.reset(sandbox, 1)).toEqual({ status: "superseded" });
		expect(await api.health(sandbox)).toEqual({ service: "discounts", status: "outage" });

		// Current/newer fence restores health.
		expect(await api.reset(sandbox, 3)).toMatchObject({ status: "reset" });
		expect(await api.health(sandbox)).toEqual({ service: "discounts", status: "healthy" });
		expect(await api.quote(sandbox, "sku-tee")).toMatchObject({ ok: true, status: 200, discount: 15 });
	});

	it("expires sandbox state on alarm", async () => {
		const sandbox = "00000000-0000-4000-8000-000000000012";
		await api.break(sandbox, 1);
		expect(await runDurableObjectAlarm(object(sandbox))).toBe(true);
		expect(await api.health(sandbox)).toEqual({ service: "discounts", status: "healthy" });
	});
});
