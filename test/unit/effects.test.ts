import { describe, expect, it } from "vitest";
import { evidenceOf } from "../../src/core/console";
import { effectKey, targetSpecOf } from "../../src/core/effects";

describe("effects port", () => {
	it("keys an effect by run and action, so replays of one step share a key", () => {
		expect(effectKey("run-1", "cap_retries")).toBe("run-1/cap_retries");
		expect(effectKey("run-1", "cap_retries")).not.toBe(effectKey("run-2", "cap_retries"));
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
