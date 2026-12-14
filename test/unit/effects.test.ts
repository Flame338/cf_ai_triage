import { describe, expect, it } from "vitest";
import { isSessionId } from "../../src/core/boundaries";
import { evidenceOf } from "../../src/core/console";
import { decodeEffectReceipt, decodeTargetToggle, effectKey, failingAllowance, judge, targetSpecOf } from "../../src/core/effects";

describe("effects port", () => {
	it("keys an effect by run and action, so replays of one step share a key", () => {
		const effect = { runId: "run-1", actionId: "cap_retries" as const, appliedAtMs: 1 };
		expect(effectKey(effect)).toBe("run-1/cap_retries");
		expect(effectKey({ ...effect, appliedAtMs: 2 })).toBe(effectKey(effect));
		expect(effectKey({ ...effect, runId: "run-2" })).not.toBe(effectKey(effect));
	});

	it("maps workflow params to the simulated target", () => {
		const sandbox = "00000000-0000-4000-8000-000000000000";
		if (!isSessionId(sandbox)) throw new Error("expected a session id");
		expect(targetSpecOf({ scenario: "persists", sandbox, operator: false })).toEqual({ kind: "simulated", scenario: "persists" });
		expect(targetSpecOf({ scenario: "persists", sandbox, operator: true })).toEqual({ kind: "simulated", scenario: "persists" });
		expect(targetSpecOf({ scenario: "persists", sandbox, operator: false }, "cloudflare")).toEqual({ kind: "simulated", scenario: "persists" });
		expect(targetSpecOf({ scenario: "persists", sandbox, operator: true }, "cloudflare")).toEqual({ kind: "cloudflare" });
	});

	it("keeps the simulator unless the toggle says exactly cloudflare", () => {
		expect(decodeTargetToggle(undefined)).toBe("simulated");
		expect(decodeTargetToggle("Cloudflare")).toBe("simulated");
		expect(decodeTargetToggle("cloudflare ")).toBe("simulated");
		expect(decodeTargetToggle("cloudflare")).toBe("cloudflare");
	});

	it("decodes stored receipts and rejects anything else", () => {
		expect(decodeEffectReceipt({ key: "k", status: "performed", observedLines: 6 })).toEqual({ key: "k", status: "performed", observedLines: 6 });
		expect(decodeEffectReceipt({ key: "k", status: "skipped", reason: "r", extra: 1 })).toEqual({ key: "k", status: "skipped", reason: "r" });
		expect(decodeEffectReceipt({ key: "k", status: "performed" })).toBeNull();
		expect(decodeEffectReceipt({ key: "k", status: "skipped" })).toBeNull();
		expect(decodeEffectReceipt({ status: "performed", observedLines: 1 })).toBeNull();
		expect(decodeEffectReceipt({ key: "k", status: "done", observedLines: 1 })).toBeNull();
		expect(decodeEffectReceipt(null)).toBeNull();
	});
});

describe("judge", () => {
	const AT = Date.UTC(2026, 11, 14, 12);
	const observed = (lines: number, failing: number, control: { lines: number; failing: number } | "closed_system" = "closed_system") => judge({ status: "observed", window: { lines, failing }, control }, AT);

	it("judges a closed system against zero, as verify-healing always has", () => {
		expect(observed(6, 0)).toEqual({ verdict: "verified", lines: 6, failing: 0, telemetryDetail: "6 lines logged after the fix at 2026-12-14T12:00:00.000Z, 0 WARN or ERROR", escalation: "not needed" });
		expect(observed(6, 1)).toMatchObject({ verdict: "failed", failing: 1 });
		expect(observed(0, 0)).toEqual({ verdict: "inconclusive", lines: 0, failing: 0, telemetryDetail: "0 lines logged after the fix at 2026-12-14T12:00:00.000Z, 0 WARN or ERROR", escalation: "no telemetry after the fix; a human must check whether it worked" });
	});

	it("judges a real system against its pre-incident error rate, not against zero", () => {
		const control = { lines: 10_000, failing: 200 };
		expect(failingAllowance(1_000, control)).toBeCloseTo(20 + 3 * Math.sqrt(20));
		expect(observed(1_000, 33, control).verdict).toBe("verified");
		expect(observed(1_000, 34, control).verdict).toBe("failed");
		expect(observed(1_000, 33, control).telemetryDetail).toBe("1000 lines logged after the fix at 2026-12-14T12:00:00.000Z, 33 WARN or ERROR; control 200 of 10000 before the incident allows 33");
	});

	it("allows a few failing lines when the control period was silent or empty", () => {
		expect(failingAllowance(50, { lines: 0, failing: 0 })).toBe(3);
		expect(failingAllowance(50, { lines: 100, failing: 0 })).toBe(3);
		expect(observed(50, 3, { lines: 0, failing: 0 }).verdict).toBe("verified");
		expect(observed(50, 4, { lines: 0, failing: 0 }).verdict).toBe("failed");
		expect(failingAllowance(50, "closed_system")).toBe(0);
	});

	it("is inconclusive, and escalates, while logs may still arrive or cannot be read", () => {
		expect(judge({ status: "not_yet", readyAtMs: AT }, AT)).toEqual({
			verdict: "inconclusive",
			lines: 0,
			failing: 0,
			telemetryDetail: "the allowed-lateness window was still open; logs are complete at 2026-12-14T12:00:00.000Z",
			escalation: "the allowed-lateness window was still open; logs are complete at 2026-12-14T12:00:00.000Z; a human must check whether it worked",
		});
		expect(judge({ status: "unavailable", reason: "logs expired" }, AT)).toEqual({ verdict: "inconclusive", lines: 0, failing: 0, telemetryDetail: "logs expired", escalation: "logs expired; a human must check whether it worked" });
	});
});

describe("evidenceOf", () => {
	it("renames failure_type and drops rank and score", () => {
		const hit = { rank: 1, id: "rb-1", kind: "runbook" as const, failure_type: "oom_memory_leak" as const, title: "t", score: 3.2, snippet: "s" };
		expect(evidenceOf(hit)).toEqual({ id: "rb-1", kind: "runbook", failureType: "oom_memory_leak", title: "t", snippet: "s" });
	});
});
