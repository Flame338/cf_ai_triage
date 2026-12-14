import { describe, expect, it } from "vitest";
import { evidenceOf } from "../../src/core/console";
import { effectKey, targetSpecOf } from "../../src/core/effects";

describe("effects port", () => {
	it("keys an effect by run and action, so replays of one step share a key", () => {
		const effect = { runId: "run-1", actionId: "cap_retries" as const, appliedAtMs: 1 };
		expect(effectKey(effect)).toBe("run-1/cap_retries");
		expect(effectKey({ ...effect, appliedAtMs: 2 })).toBe(effectKey(effect));
		expect(effectKey({ ...effect, runId: "run-2" })).not.toBe(effectKey(effect));
	});

	it("maps workflow params to the simulated target", () => {
		expect(targetSpecOf({ scenario: "persists" })).toEqual({ kind: "simulated", scenario: "persists" });
	});
});

describe("evidenceOf", () => {
	it("renames failure_type and drops rank and score", () => {
		const hit = { rank: 1, id: "rb-1", kind: "runbook" as const, failure_type: "oom_memory_leak" as const, title: "t", score: 3.2, snippet: "s" };
		expect(evidenceOf(hit)).toEqual({ id: "rb-1", kind: "runbook", failureType: "oom_memory_leak", title: "t", snippet: "s" });
	});
});
