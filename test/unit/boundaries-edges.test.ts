import { describe, expect, it } from "vitest";
import {
	aiResponseField,
	decodeApprovalAnswer,
	decodeChatRequest,
	decodeCitedIds,
	decodeDiagnosis,
	decodeKillSwitch,
	decodeModelText,
	decodeRemediationParams,
	decodeRemediationRequest,
	decodeSources,
	DEFAULT_STABILIZATION_SECONDS,
	stabilizationWindow,
	isFailureType,
	isHealthStatus,
	isKind,
	isKnownErrorStatus,
	isRecord,
	isVerdict,
	MAX_QUERY_LENGTH,
	parseAiJson,
	parseSearchQuery,
} from "../../src/core/boundaries";

const search = (qs: string) => parseSearchQuery(new URLSearchParams(qs));

describe("parseSearchQuery edges", () => {
	it("defaults the limit to 5 and the kind to null", () => {
		expect(search("q=x")).toEqual({ ok: true, value: { query: "x", limit: 5, kind: null } });
	});

	it("accepts a query of exactly the maximum length and rejects one more", () => {
		expect(search(`q=${"a".repeat(MAX_QUERY_LENGTH)}`).ok).toBe(true);
		expect(search(`q=${"a".repeat(MAX_QUERY_LENGTH + 1)}`)).toEqual({ ok: false, error: `q is longer than ${MAX_QUERY_LENGTH} characters` });
	});

	it("rejects a missing or blank query", () => {
		expect(search("")).toEqual({ ok: false, error: "q is required" });
		expect(search("q=%20%20")).toEqual({ ok: false, error: "q is required" });
	});

	it("accepts limits 1 and 20 and rejects 0, 21 and fractions", () => {
		expect(search("q=x&limit=1")).toMatchObject({ ok: true, value: { limit: 1 } });
		expect(search("q=x&limit=20")).toMatchObject({ ok: true, value: { limit: 20 } });
		for (const bad of ["0", "21", "2.5", "abc"]) expect(search(`q=x&limit=${bad}`)).toEqual({ ok: false, error: "limit must be an integer from 1 to 20" });
	});

	it("rejects an unknown kind and names the allowed ones", () => {
		expect(search("q=x&kind=memo")).toEqual({ ok: false, error: "kind must be one of runbook, postmortem, log" });
	});
});

describe("type guards", () => {
	it("accept only their own literals", () => {
		expect([isKind("log"), isKind("memo"), isKind(1)]).toEqual([true, false, false]);
		expect([isFailureType("oom_memory_leak"), isFailureType("oom"), isFailureType(null)]).toEqual([true, false, false]);
		expect([isHealthStatus("HEALING"), isHealthStatus("healing"), isHealthStatus(undefined)]).toEqual([true, false, false]);
		expect([isVerdict("inconclusive"), isVerdict("maybe"), isVerdict(0)]).toEqual([true, false, false]);
		expect([isKnownErrorStatus("active"), isKnownErrorStatus("nope"), isKnownErrorStatus({})]).toEqual([true, false, false]);
	});

	it("isRecord rejects null and arrays", () => {
		expect([isRecord({}), isRecord(null), isRecord([]), isRecord("x")]).toEqual([true, false, false, false]);
	});
});

describe("parseAiJson", () => {
	const id = (value: unknown) => ({ ok: true as const, value });

	it("strips a bare fence and passes objects through untouched", () => {
		expect(parseAiJson("```\n[1]\n```", id)).toEqual({ ok: true, value: [1] });
		const obj = { a: 1 };
		expect(parseAiJson(obj, id)).toEqual({ ok: true, value: obj });
	});

	it("reports the parser's message", () => {
		const res = parseAiJson("{", id);
		expect(res.ok).toBe(false);
		if (!res.ok) expect(res.error).toMatch(/^invalid JSON from AI boundary: /);
	});
});

describe("decodeDiagnosis", () => {
	const good = { actionId: "cap_retries", confidence: 0.5, summary: " s ", rootCause: "r", rationale: "why" };

	it("trims text fields and keeps confidence at both ends of the range", () => {
		expect(decodeDiagnosis(good)).toEqual({ ok: true, value: { ...good, summary: "s" } });
		expect(decodeDiagnosis({ ...good, confidence: 0 }).ok).toBe(true);
		expect(decodeDiagnosis({ ...good, confidence: 1 }).ok).toBe(true);
	});

	it("cuts text fields to 600 characters", () => {
		const res = decodeDiagnosis({ ...good, rationale: "x".repeat(700) });
		expect(res.ok && res.value.rationale.length).toBe(600);
	});

	it("rejects each bad field with its own error", () => {
		expect(decodeDiagnosis(null)).toEqual({ ok: false, error: "expected a JSON object" });
		expect(decodeDiagnosis({ ...good, actionId: "reboot" }).ok).toBe(false);
		expect(decodeDiagnosis({ ...good, confidence: -0.01 })).toEqual({ ok: false, error: "confidence must be a number from 0 to 1, got -0.01" });
		expect(decodeDiagnosis({ ...good, confidence: 1.01 }).ok).toBe(false);
		expect(decodeDiagnosis({ ...good, confidence: Number.NaN }).ok).toBe(false);
		expect(decodeDiagnosis({ ...good, rootCause: "  " })).toEqual({ ok: false, error: "rootCause must be a non-empty string" });
	});
});

describe("small decoders", () => {
	it("aiResponseField reads response only from a record", () => {
		expect(aiResponseField({ response: "x" })).toBe("x");
		expect(aiResponseField("x")).toBeUndefined();
	});

	it("decodeKillSwitch needs a boolean", () => {
		expect(decodeKillSwitch({ enabled: false })).toEqual({ ok: true, value: { enabled: false } });
		expect(decodeKillSwitch({ enabled: "true" }).ok).toBe(false);
		expect(decodeKillSwitch(null).ok).toBe(false);
	});

	it("decodeRemediationRequest defaults to heals and rejects other scenarios", () => {
		expect(decodeRemediationRequest(undefined)).toEqual({ ok: true, value: { scenario: "heals" } });
		expect(decodeRemediationRequest(null)).toEqual({ ok: true, value: { scenario: "heals" } });
		expect(decodeRemediationRequest({})).toEqual({ ok: true, value: { scenario: "heals" } });
		expect(decodeRemediationRequest({ scenario: "silent" })).toEqual({ ok: true, value: { scenario: "silent" } });
		expect(decodeRemediationRequest({ scenario: "explodes" })).toEqual({ ok: false, error: "scenario must be one of heals, persists, silent" });
		expect(decodeRemediationRequest([])).toEqual({ ok: false, error: "expected a JSON object" });
	});

	it("decodeRemediationParams needs a v4 session id and keeps the scenario rules", () => {
		const sandbox = "00000000-0000-4000-8000-000000000000";
		expect(decodeRemediationParams({ sandbox })).toEqual({ ok: true, value: { scenario: "heals", sandbox, target: "simulated" } });
		expect(decodeRemediationParams({ sandbox, scenario: "explodes" }).ok).toBe(false);
		for (const bad of [{}, { sandbox: "triage" }, { sandbox: "00000000-0000-1000-8000-000000000000" }, null]) {
			expect(decodeRemediationParams(bad)).toEqual({ ok: false, error: "sandbox must be a session id" });
		}
	});

	it("decodeApprovalAnswer trims the approver and bounds it at 64 characters", () => {
		expect(decodeApprovalAnswer({ approved: false, by: "  ada " })).toEqual({ ok: true, value: { approved: false, by: "ada" } });
		expect(decodeApprovalAnswer({ approved: true, by: "a".repeat(64) }).ok).toBe(true);
		expect(decodeApprovalAnswer({ approved: true, by: "a".repeat(65) }).ok).toBe(false);
		expect(decodeApprovalAnswer({ approved: true, by: " " }).ok).toBe(false);
		expect(decodeApprovalAnswer({ approved: "yes", by: "ada" })).toEqual({ ok: false, error: "approved must be true or false" });
		expect(decodeApprovalAnswer("x")).toEqual({ ok: false, error: "expected a JSON object" });
	});

	it("stabilizationWindow accepts 0 to 3600 from strings or numbers, else falls back to the default and says why", () => {
		expect(stabilizationWindow("0")).toEqual({ seconds: 0, invalid: null });
		expect(stabilizationWindow(" 3600 ")).toEqual({ seconds: 3600, invalid: null });
		expect(stabilizationWindow(30)).toEqual({ seconds: 30, invalid: null });
		for (const bad of ["3601", "-1", "", "1.5", undefined, true]) {
			const window = stabilizationWindow(bad);
			expect(window.seconds).toBe(DEFAULT_STABILIZATION_SECONDS);
			expect(window.invalid).toContain("VERIFY_STABILIZATION_SECONDS");
		}
	});

	it("decodeChatRequest bounds the message at 500 and the approver at 64", () => {
		expect(decodeChatRequest({ message: " hi " })).toEqual({ ok: true, value: { message: "hi", approver: null } });
		expect(decodeChatRequest({ message: "m".repeat(500) }).ok).toBe(true);
		expect(decodeChatRequest({ message: "m".repeat(501) }).ok).toBe(false);
		expect(decodeChatRequest({ message: "" }).ok).toBe(false);
		expect(decodeChatRequest({ message: "hi", approver: " ada " })).toEqual({ ok: true, value: { message: "hi", approver: "ada" } });
		expect(decodeChatRequest({ message: "hi", approver: "a".repeat(65) }).ok).toBe(false);
		expect(decodeChatRequest({ message: "hi", approver: 7 }).ok).toBe(false);
	});

	it("decodeModelText needs non-blank text and keeps it verbatim", () => {
		expect(decodeModelText(" a ")).toEqual({ ok: true, value: " a " });
		expect(decodeModelText(" ").ok).toBe(false);
		expect(decodeModelText(1).ok).toBe(false);
	});

	it("column decoders drop what they cannot read", () => {
		expect(decodeCitedIds('["a", 1, "b"]')).toEqual(["a", "b"]);
		expect(decodeCitedIds("{")).toEqual([]);
		expect(decodeCitedIds('{"a":1}')).toEqual([]);
		const source = { id: "rb-1", kind: "runbook", failureType: "nope", title: "t", snippet: "s" };
		expect(decodeSources(JSON.stringify([source, { ...source, kind: "memo" }, null]))).toEqual([{ ...source, failureType: null }]);
	});
});
