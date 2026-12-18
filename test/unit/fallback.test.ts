import { describe, expect, it } from "vitest";
import { projectRun, type GuardCheck } from "../../src/core/console";
import { attemptKey, attemptPhase, planFallback, type FallbackContext } from "../../src/core/fallback";

const failedFastPath: FallbackContext = { verdict: "failed", source: "kedb", actionId: "rollback_last_deploy", appliedInIncident: 1, disruptionBudget: 2 };

const check = (phase: string, name: string, passed: boolean, createdAtMs: number, detail = ""): GuardCheck => ({ phase, name, passed, detail, createdAtMs });

describe("planFallback", () => {
	it("falls back once after a failed fast-path fix, undoing it when it is reversible", () => {
		expect(planFallback(failedFastPath)).toEqual({
			kind: "fallback",
			compensate: true,
			reason: "undo rollback_last_deploy, then search and diagnose once more (1 of 2 remediations left)",
		});
		expect(planFallback({ ...failedFastPath, actionId: "purge_price_cache" })).toMatchObject({ kind: "fallback", compensate: false });
	});

	it("never falls back from the slow path or from a fix that did not fail", () => {
		expect(planFallback({ ...failedFastPath, source: "llama" }).kind).toBe("none");
		expect(planFallback({ ...failedFastPath, verdict: "verified" }).kind).toBe("none");
		expect(planFallback({ ...failedFastPath, verdict: "inconclusive" }).kind).toBe("none");
	});

	it("escalates instead of a second fix once the disruption budget is spent", () => {
		expect(planFallback({ ...failedFastPath, appliedInIncident: 2 })).toEqual({
			kind: "escalate",
			compensate: false,
			reason: "2 of 2 remediations already applied to this incident; a human must take over",
		});
	});

	it("keys the second attempt apart from the first", () => {
		expect(attemptKey("run-1", 1)).toBe("run-1");
		expect(attemptKey("run-1", 2)).toBe("run-1-fallback");
		expect(attemptPhase("decide", 1)).toBe("decide");
		expect(attemptPhase("decide", 2)).toBe("fallback:decide");
	});
});

describe("projectRun with a fallback", () => {
	const firstAttempt = [
		check("kedb", "source", true, 1, "kedb"),
		check("decide", "kill_switch", true, 2),
		check("apply", "permission", true, 3),
		check("verify", "healing_verified", false, 4),
	];
	const plan = [check("fallback", "kedb_demoted", true, 5, "ke-1 proposed rollback_last_deploy"), check("fallback", "slow_path_fallback", true, 5, "undo it")];

	it("shows the slow-path attempt while it diagnoses, after the fast path failed", () => {
		const view = projectRun("r", "running", [...firstAttempt, ...plan], null, 30);
		expect(view.path).toBe("llama");
		expect(view.fallback).toEqual({ demoted: "ke-1 proposed rollback_last_deploy", compensation: null, state: "retrying", detail: "undo it" });
		expect(view.stages.map((s) => `${s.stage}:${s.state}`)).toEqual(["telemetry:done", "kedb:done", "diagnose:active", "decide:pending", "approval:pending", "apply:pending", "stabilize:pending", "verify:pending"]);
		expect(view.guardChecks).toHaveLength(6);
	});

	it("reads the second attempt's own checks for the stepper and the approval gate", () => {
		const second = [check("fallback:decide", "kill_switch", false, 6), check("fallback:approval", "human_approval", true, 7), check("fallback:apply", "permission", true, 8), check("fallback:verify", "healing_verified", true, 9)];
		const view = projectRun("r", "complete", [...firstAttempt, ...plan, check("fallback", "compensation", true, 5, "undid it"), ...second], null, 30);
		expect(view.decision.map((c) => c.name)).toEqual(["kill_switch"]);
		expect(view.fallback?.compensation).toEqual({ passed: true, detail: "undid it" });
		expect(view.stages.find((s) => s.stage === "verify")?.state).toBe("done");
	});

	it("marks the fallback escalated when the plan stops short of a second fix", () => {
		const stopped = [plan[0], check("fallback", "slow_path_fallback", false, 5, "no second attempt: budget spent")];
		const view = projectRun("r", "complete", [...firstAttempt, ...stopped], null, 30);
		expect(view.path).toBe("kedb");
		expect(view.fallback).toMatchObject({ state: "escalated", detail: "no second attempt: budget spent" });
		expect(view.stages.find((s) => s.stage === "verify")?.state).toBe("failed");
	});
});
