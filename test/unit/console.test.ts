import { describe, expect, it } from "vitest";
import { projectRun, proposedActionOf, type GuardCheck, type ProposalView, type RunView } from "../../src/core/console";

const check = (phase: string, name: string, passed: boolean, detail = "", createdAtMs = 0): GuardCheck => ({ phase, name, passed, detail, createdAtMs });
const stagesOf = (view: RunView) => Object.fromEntries(view.stages.map((s) => [s.stage, s.state]));

const slowLookup = [check("kedb", "source", false, "llama"), check("kedb", "kedb_match", false)];
const fastLookup = [check("kedb", "source", true, "kedb"), check("kedb", "kedb_match", true)];
const decided = [check("decide", "outcome_proposed", true), check("decide", "kill_switch", true)];
const held = [check("decide", "outcome_proposed", true), check("decide", "scope", false)];

const kedbProposal: ProposalView = { source: "kedb", knownErrorId: "ke-1", actionId: "cap_retries", overlap: { jaccard: 1, containment: 1 } };
const diagnosed: ProposalView = {
	source: "llama",
	query: "retry storm",
	evidence: ["rb-001"],
	outcome: { status: "proposed", actionId: "rollback_last_deploy", summary: "s", rootCause: "r", rationale: "why", confidence: 0.82, attempts: 1 },
};
const undiagnosed: ProposalView = { source: "llama", query: "", evidence: [], outcome: { status: "needs_human", reason: "no valid diagnosis", errors: ["bad json"], attempts: 2 } };

describe("projectRun", () => {
	it("passes the proposal through, and is null when none was stored", () => {
		expect(projectRun("r", "running", [...slowLookup, ...held], diagnosed, 30).proposal).toEqual(diagnosed);
		expect(projectRun("r", "running", [], null, 30).proposal).toBeNull();
	});

	it("puts a run that has written nothing yet in telemetry", () => {
		const view = projectRun("r", "running", [], null, 30);
		expect(view.path).toBeNull();
		expect(stagesOf(view)).toMatchObject({ telemetry: "active", kedb: "pending", verify: "pending" });
		expect(view.awaitingApproval).toBe(false);
	});

	it("marks a slow-path run held by a failed decide check as awaiting approval", () => {
		const view = projectRun("r", "running", [...slowLookup, ...held], null, 30);
		expect(view.path).toBe("llama");
		expect(stagesOf(view)).toEqual({ telemetry: "done", kedb: "done", diagnose: "done", decide: "done", approval: "active", apply: "pending", stabilize: "pending", verify: "pending" });
		expect(view.awaitingApproval).toBe(true);
		expect(projectRun("r", "running", [...slowLookup, ...decided], null, 30).awaitingApproval).toBe(false);
		expect(projectRun("r", "complete", [...slowLookup, ...held], null, 30).awaitingApproval).toBe(false);
	});

	it("skips diagnosis and approval on the fast path and counts down the stabilize sleep from apply", () => {
		const view = projectRun("r", "waiting", [...fastLookup, ...decided, check("apply", "permission", true, "", 1_000)], null, 30);
		expect(view.path).toBe("kedb");
		expect(stagesOf(view)).toMatchObject({ diagnose: "skipped", approval: "skipped", apply: "done", stabilize: "active", verify: "pending" });
		expect(view.awaitingApproval).toBe(false);
		expect(view.stabilizeEndsAtMs).toBe(31_000);
	});

	it("settles every stage once a run is verified", () => {
		const checks = [...slowLookup, ...decided, check("approval", "human_approval", true), check("apply", "permission", true), check("verify", "healing_verified", true)];
		const view = projectRun("r", "complete", checks, null, 30);
		expect(view.stages.every((s) => s.state === "done")).toBe(true);
		expect(view.stabilizeEndsAtMs).toBeNull();
	});

	it("fails the stages a rejection and a failed verification settle", () => {
		const rejected = projectRun("r", "complete", [...slowLookup, ...decided, check("approval", "human_approval", false)], null, 30);
		expect(stagesOf(rejected)).toMatchObject({ approval: "failed", apply: "skipped", verify: "skipped" });
		const failed = projectRun("r", "complete", [...fastLookup, ...decided, check("apply", "permission", true), check("verify", "healing_verified", false)], null, 30);
		expect(stagesOf(failed)).toMatchObject({ stabilize: "done", verify: "failed" });
	});

	it("skips what an ended run never reached", () => {
		expect(stagesOf(projectRun("r", "complete", [], null, 30))).toMatchObject({ telemetry: "done", kedb: "skipped", verify: "skipped" });
		expect(stagesOf(projectRun("r", "errored", [...slowLookup], null, 30))).toMatchObject({ kedb: "done", diagnose: "skipped", decide: "skipped" });
	});
});

describe("projectRun phases", () => {
	const phasesOf = (view: RunView) => Object.fromEntries(view.phases.map((p) => [p.phase, [p.state, p.startMs, p.endMs]]));
	const at = (ms: number) => (c: GuardCheck) => ({ ...c, createdAtMs: ms });

	it("chains each phase from the run's start to the last check of its phases", () => {
		const checks = [...slowLookup.map(at(1_000)), ...decided.map(at(4_000)), check("approval", "human_approval", true, "", 9_000), check("apply", "permission", true, "", 9_500), check("verify", "healing_verified", true, "", 40_000)];
		expect(phasesOf(projectRun("r", "complete", checks, null, 30, null, null, 0))).toEqual({
			logs: ["done", 0, 1_000],
			diagnosis: ["done", 1_000, 4_000],
			approval: ["done", 4_000, 9_000],
			apply: ["done", 9_000, 9_500],
			verify: ["done", 9_500, 40_000],
		});
	});

	it("gives a fast-path run no diagnosis or approval span, so apply follows the lookup", () => {
		const checks = [...fastLookup.map(at(200)), ...decided.map(at(250)), check("apply", "permission", true, "", 300)];
		expect(phasesOf(projectRun("r", "waiting", checks, null, 30, null, null, 0))).toEqual({
			logs: ["done", 0, 200],
			diagnosis: ["done", 200, 250],
			approval: ["skipped", null, null],
			apply: ["done", 250, 300],
			verify: ["active", 300, null],
		});
	});

	it("leaves the phase a run waits in open, and the ones after it pending", () => {
		const view = projectRun("r", "running", [...slowLookup.map(at(1_000)), ...held.map(at(3_000))], null, 30, null, null, 0);
		expect(phasesOf(view)).toMatchObject({ approval: ["active", 3_000, null], apply: ["pending", null, null], verify: ["pending", null, null] });
	});

	it("fails the phase a failed stage is in", () => {
		const checks = [...fastLookup, ...decided, check("apply", "permission", true), check("verify", "healing_verified", false)];
		expect(projectRun("r", "complete", checks, null, 30).phases.find((p) => p.phase === "verify")?.state).toBe("failed");
	});

	it("has no start for the first phase when the run's start time is unknown", () => {
		const view = projectRun("r", "running", slowLookup.map(at(1_000)), null, 30);
		expect(view.startedAtMs).toBeNull();
		expect(phasesOf(view)).toMatchObject({ logs: ["done", null, 1_000], diagnosis: ["active", 1_000, null] });
	});
});

describe("proposedActionOf", () => {
	it("names the action of a KEDB match or a model diagnosis, and none for a failed diagnosis", () => {
		expect(proposedActionOf(kedbProposal)).toBe("cap_retries");
		expect(proposedActionOf(diagnosed)).toBe("rollback_last_deploy");
		expect(proposedActionOf(undiagnosed)).toBeNull();
	});
});
