import { describe, expect, it } from "vitest";
import { checkPricePayload, evaluateRequestsInvariants } from "../../src/core/invariants";
import type { TargetRequest } from "../../src/core/target-api";

function req(overrides: Partial<TargetRequest> = {}): TargetRequest {
	return {
		requestId: "req-1",
		atMs: 1_000,
		route: "GET /price",
		status: 200,
		latencyMs: 3,
		configVersion: 1,
		source: "triage",
		error: null,
		stack: null,
		workerVersion: null,
		responseBody: JSON.stringify({ sku: "sku-tee", qty: 1, currency: "USD", subtotal: "24.00", discount: "15.00%", total: "20.40" }),
		...overrides,
	};
}

describe("checkPricePayload", () => {
	it("accepts healthy live, fallback, and 100% free quotes", () => {
		expect(checkPricePayload(JSON.stringify({ sku: "sku-tee", qty: 1, currency: "USD", subtotal: "24.00", discount: "15.00%", total: "20.40" }))).toEqual({
			ok: true,
			quote: { sku: "sku-tee", qty: 1, currency: "USD", subtotal: 24, discountPct: 15, total: 20.4 },
		});
		expect(checkPricePayload(JSON.stringify({ sku: "sku-tee", qty: 1, currency: "USD", subtotal: "24.00", discount: "0.00%", total: "24.00", fallback: true }))).toMatchObject({ ok: true });
		expect(checkPricePayload(JSON.stringify({ sku: "sku-pin", qty: 2, currency: "USD", subtotal: "8.50", discount: "100.00%", total: "0.00" }))).toMatchObject({ ok: true });
		expect(checkPricePayload(JSON.stringify({ sku: "sku-mug", qty: 1, currency: "USD", subtotal: "14.50", discount: "15.00%", total: "12.32" }))).toMatchObject({ ok: true });
		expect(checkPricePayload(JSON.stringify({ sku: "sku-mug", qty: 3, currency: "USD", subtotal: "43.50", discount: "15.00%", total: "36.98" }))).toMatchObject({ ok: true });
		expect(checkPricePayload(JSON.stringify({ sku: "sku-pin", qty: 2, currency: "USD", subtotal: "8.50", discount: "15.00%", total: "7.22" }))).toMatchObject({ ok: true });
	});

	it("catches negative totals and discount > 100% on HTTP 200 payloads", () => {
		const report = checkPricePayload(JSON.stringify({ sku: "sku-tee", qty: 1, currency: "USD", subtotal: "24.00", discount: "125.00%", total: "-6.00" }));
		expect(report.ok).toBe(false);
		if (report.ok) return;
		expect(report.violations.map((v) => v.code)).toEqual(["discount_out_of_range", "total_negative"]);
		expect(report.summary).toBe("InvariantError: HTTP 200 payload violated pricing invariants [discount_out_of_range, total_negative] (subtotal=24.00, discount=125.00%, total=-6.00)");
	});

	it("catches sign inversion (total > subtotal) and arithmetic mismatch", () => {
		const inverted = checkPricePayload(JSON.stringify({ sku: "sku-tee", qty: 1, currency: "USD", subtotal: "24.00", discount: "15.00%", total: "27.60" }));
		expect(inverted.ok).toBe(false);
		if (!inverted.ok) expect(inverted.violations.map((v) => v.code)).toEqual(["total_exceeds_subtotal", "arithmetic_mismatch"]);

		const wrongMath = checkPricePayload(JSON.stringify({ sku: "sku-tee", qty: 1, currency: "USD", subtotal: "24.00", discount: "15.00%", total: "10.00" }));
		expect(wrongMath.ok).toBe(false);
		if (!wrongMath.ok) expect(wrongMath.violations.map((v) => v.code)).toEqual(["arithmetic_mismatch"]);
	});

	it("catches NaN, Infinity, non-positive subtotal, and invalid schema or empty bodies", () => {
		const nan = checkPricePayload(JSON.stringify({ sku: "sku-tee", qty: 1, currency: "USD", subtotal: "24.00", discount: "NaN%", total: "NaN" }));
		expect(nan.ok).toBe(false);
		if (!nan.ok) expect(nan.violations.map((v) => v.code)).toEqual(["non_finite_amount"]);

		const zeroSub = checkPricePayload(JSON.stringify({ sku: "sku-tee", qty: 1, currency: "USD", subtotal: "0.00", discount: "15.00%", total: "0.00" }));
		expect(zeroSub.ok).toBe(false);
		if (!zeroSub.ok) expect(zeroSub.violations.map((v) => v.code)).toEqual(["non_positive_subtotal"]);

		expect(checkPricePayload(null)).toMatchObject({ ok: false, violations: [{ code: "invalid_quote_schema" }] });
		expect(checkPricePayload("{bad")).toMatchObject({ ok: false, violations: [{ code: "invalid_quote_schema" }] });
		expect(checkPricePayload(JSON.stringify({ sku: "sku-tee" }))).toMatchObject({ ok: false, violations: [{ code: "invalid_quote_schema" }] });
	});
});

describe("evaluateRequestsInvariants", () => {
	it("checks only GET /price 2xx responses and turns violations into TargetError entries", () => {
		const result = evaluateRequestsInvariants([
			req({ requestId: "ok" }),
			req({
				requestId: "bad",
				atMs: 2_000,
				configVersion: 3,
				responseBody: JSON.stringify({ sku: "sku-tee", qty: 1, currency: "USD", subtotal: "24.00", discount: "125.00%", total: "-6.00" }),
			}),
			req({ requestId: "err500", status: 500, responseBody: null }),
			req({ requestId: "notfound", route: "GET /admin", status: 404, responseBody: null }),
		]);
		expect(result.checked).toBe(2);
		expect(result.failed).toBe(1);
		expect(result.violations).toHaveLength(1);
		expect(result.errors).toEqual([
			{
				atMs: 2_000,
				route: "GET /price",
				configVersion: 3,
				message: "InvariantError: HTTP 200 payload violated pricing invariants [discount_out_of_range, total_negative] (subtotal=24.00, discount=125.00%, total=-6.00)",
			},
		]);
	});
});
