import type { TargetError, TargetRequest } from "./target-api";

export type PriceInvariantCode =
	| "invalid_quote_schema"
	| "non_finite_amount"
	| "non_positive_subtotal"
	| "discount_out_of_range"
	| "total_negative"
	| "total_exceeds_subtotal"
	| "arithmetic_mismatch";

export interface PriceInvariantViolation {
	code: PriceInvariantCode;
	detail: string;
}

export interface ParsedQuote {
	sku: string;
	qty: number;
	currency: string;
	subtotal: number;
	discountPct: number;
	total: number;
}

export type PriceInvariantReport =
	| { ok: true; quote: ParsedQuote }
	| { ok: false; violations: PriceInvariantViolation[]; summary: string };

export interface RequestInvariantEvaluation {
	checked: number;
	failed: number;
	violations: string[];
	errors: TargetError[];
}

const ARITHMETIC_EPSILON = 0.01;

function parseStrictNumber(raw: string): number {
	const trimmed = raw.trim();
	if (trimmed === "") return Number.NaN;
	return Number(trimmed);
}

function parsePercent(raw: string): number {
	const trimmed = raw.trim();
	if (!trimmed.endsWith("%")) return Number.NaN;
	return parseStrictNumber(trimmed.slice(0, -1));
}

function formatSummary(codes: readonly PriceInvariantCode[], context: string): string {
	return `InvariantError: HTTP 200 payload violated pricing invariants [${codes.join(", ")}] (${context})`;
}

export function checkPricePayload(body: string | null | undefined): PriceInvariantReport {
	if (typeof body !== "string" || body.trim() === "") {
		const violations: PriceInvariantViolation[] = [{ code: "invalid_quote_schema", detail: "missing response body" }];
		return { ok: false, violations, summary: formatSummary(["invalid_quote_schema"], "empty body") };
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(body);
	} catch {
		const violations: PriceInvariantViolation[] = [{ code: "invalid_quote_schema", detail: "response body is not valid JSON" }];
		return { ok: false, violations, summary: formatSummary(["invalid_quote_schema"], "malformed JSON") };
	}
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
		const violations: PriceInvariantViolation[] = [{ code: "invalid_quote_schema", detail: "expected JSON object" }];
		return { ok: false, violations, summary: formatSummary(["invalid_quote_schema"], "non-object JSON") };
	}

	const sku = "sku" in parsed ? parsed.sku : undefined;
	const qty = "qty" in parsed ? parsed.qty : undefined;
	const currency = "currency" in parsed ? parsed.currency : undefined;
	const rawSubtotal = "subtotal" in parsed ? parsed.subtotal : undefined;
	const rawDiscount = "discount" in parsed ? parsed.discount : undefined;
	const rawTotal = "total" in parsed ? parsed.total : undefined;

	if (
		typeof sku !== "string" ||
		sku.length === 0 ||
		typeof qty !== "number" ||
		!Number.isInteger(qty) ||
		qty < 1 ||
		typeof currency !== "string" ||
		currency.length === 0 ||
		typeof rawSubtotal !== "string" ||
		typeof rawDiscount !== "string" ||
		typeof rawTotal !== "string"
	) {
		const violations: PriceInvariantViolation[] = [{ code: "invalid_quote_schema", detail: "missing or mistyped quote fields" }];
		return { ok: false, violations, summary: formatSummary(["invalid_quote_schema"], "invalid quote fields") };
	}

	const subtotal = parseStrictNumber(rawSubtotal);
	const discountPct = parsePercent(rawDiscount);
	const total = parseStrictNumber(rawTotal);
	const violations: PriceInvariantViolation[] = [];

	if (!Number.isFinite(subtotal) || !Number.isFinite(discountPct) || !Number.isFinite(total)) {
		violations.push({ code: "non_finite_amount", detail: `non-finite amounts (subtotal=${rawSubtotal}, discount=${rawDiscount}, total=${rawTotal})` });
	} else {
		if (subtotal <= 0) {
			violations.push({ code: "non_positive_subtotal", detail: `subtotal ${rawSubtotal} must be > 0` });
		}
		if (discountPct < 0 || discountPct > 100) {
			violations.push({ code: "discount_out_of_range", detail: `discount ${rawDiscount} outside [0%, 100%]` });
		}
		if (total < 0) {
			violations.push({ code: "total_negative", detail: `total ${rawTotal} is negative` });
		}
		if (total > subtotal) {
			violations.push({ code: "total_exceeds_subtotal", detail: `total ${rawTotal} exceeds subtotal ${rawSubtotal}` });
		}
		const expected = subtotal * (1 - discountPct / 100);
		if (Math.abs(total - expected) > ARITHMETIC_EPSILON) {
			violations.push({ code: "arithmetic_mismatch", detail: `total ${rawTotal} does not match expected ${expected.toFixed(2)}` });
		}
	}

	if (violations.length > 0) {
		const codes = violations.map((v) => v.code);
		const context = `subtotal=${rawSubtotal}, discount=${rawDiscount}, total=${rawTotal}`;
		return { ok: false, violations, summary: formatSummary(codes, context) };
	}

	return { ok: true, quote: { sku, qty, currency, subtotal, discountPct, total } };
}

export function evaluateRequestsInvariants(requests: readonly TargetRequest[]): RequestInvariantEvaluation {
	let checked = 0;
	let failed = 0;
	const seenViolations = new Set<string>();
	const errors: TargetError[] = [];

	for (const request of requests) {
		if (request.route !== "GET /price" || request.status < 200 || request.status >= 300) continue;
		checked++;
		const report = checkPricePayload(request.responseBody);
		if (!report.ok) {
			failed++;
			seenViolations.add(report.summary);
			errors.push({
				atMs: request.atMs,
				route: request.route,
				message: report.summary,
				configVersion: request.configVersion ?? 0,
			});
		}
	}

	return { checked, failed, violations: [...seenViolations], errors };
}
