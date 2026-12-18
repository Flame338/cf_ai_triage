import { describe, expect, it } from "vitest";
import { projectRun, type GuardCheck, type ProposalView } from "../../src/core/console";
import { compareRuns, computeRunMetrics } from "../../src/core/metrics";

const check = (phase: string, name: string, passed: boolean, createdAtMs: number, detail = ""): GuardCheck => ({
	phase,
	name,
	passed,
	detail,
	createdAtMs,
});

const kedbProposal: ProposalView = {
	source: "kedb",
	knownErrorId: "ke-1",
	actionId: "rollback_config",
	overlap: { jaccard: 1, containment: 1 },
};

const llamaProposal = (neurons?: number): ProposalView => ({
	source: "llama",
	query: "discount toFixed",
	evidence: ["rb-bad-config-deploy"],
	...(neurons === undefined ? {} : { neurons }),
	outcome: {
		status: "proposed",
		actionId: "rollback_config",
		summary: "s",
		rootCause: "r",
		rationale: "w",
		confidence: 0.9,
		attempts: 1,
	},
});

describe("computeRunMetrics", () => {
	it("computes phase durations, totalMs, diagnoseMs and neurons", () => {
		const checks = [
			check("kedb", "source", false, 1_500),
			check("decide", "outcome_proposed", true, 5_000),
			check("approval", "human_approval", true, 7_000),
			check("apply", "permission", true, 7_200),
			check("verify", "healing_verified", true, 10_000),
		];
		const run = projectRun("slow-1", "complete", checks, llamaProposal(184), 0, null, null, 1_000);
		expect(run.metrics).toEqual({
			totalMs: 9_000,
			diagnoseMs: 3_500,
			neurons: 184,
			phases: {
				logs: 500,
				diagnosis: 3_500,
				approval: 2_000,
				apply: 200,
				verify: 2_800,
			},
		});
	});

	it("returns 0 neurons for KEDB or missing neurons and nulls when timestamps are absent", () => {
		const metrics = computeRunMetrics(null, [], [], kedbProposal);
		expect(metrics).toEqual({
			totalMs: null,
			diagnoseMs: null,
			neurons: 0,
			phases: { logs: null, diagnosis: null, approval: null, apply: null, verify: null },
		});
		expect(computeRunMetrics(100, [], [], llamaProposal()).neurons).toBe(0);
	});
});

describe("compareRuns", () => {
	const makeSlow = (id: string, startedAtMs: number, endOffsetMs: number, neurons: number) =>
		projectRun(
			id,
			"complete",
			[
				check("kedb", "source", false, startedAtMs + 200, "llama"),
				check("decide", "outcome_proposed", true, startedAtMs + 1_200),
				check("apply", "permission", true, startedAtMs + 1_300),
				check("verify", "healing_verified", true, startedAtMs + endOffsetMs),
			],
			llamaProposal(neurons),
			0,
			null,
			null,
			startedAtMs,
		);

	const makeFast = (id: string, startedAtMs: number, endOffsetMs: number) =>
		projectRun(
			id,
			"complete",
			[
				check("kedb", "source", true, startedAtMs + 100, "kedb"),
				check("decide", "outcome_proposed", true, startedAtMs + 120),
				check("apply", "permission", true, startedAtMs + 150),
				check("verify", "healing_verified", true, startedAtMs + endOffsetMs),
			],
			kedbProposal,
			0,
			null,
			null,
			startedAtMs,
		);

	it("compares latest completed fast and slow runs, computes averages and ignores incomplete runs", () => {
		const running = projectRun("in-flight", "running", [check("kedb", "source", false, 5_100)], llamaProposal(90), 0, null, null, 5_000);
		const slowOlder = makeSlow("slow-1", 1_000, 4_000, 200);
		const slowNewer = makeSlow("slow-2", 2_000, 6_000, 160);
		const fast = makeFast("fast-1", 3_000, 1_500);

		const cmp = compareRuns([running, slowOlder, fast, slowNewer]);
		expect(cmp.fast).toMatchObject({ runId: "fast-1", totalMs: 1_500, diagnoseMs: 20, neurons: 0, count: 1, avgTotalMs: 1_500 });
		expect(cmp.slow).toMatchObject({ runId: "slow-2", totalMs: 6_000, diagnoseMs: 1_000, neurons: 160, count: 2, avgTotalMs: 5_000 });
		expect(cmp.savedMs).toBe(4_500);
		expect(cmp.speedupRatio).toBe(4);
		expect(cmp.savedNeurons).toBe(160);
	});

	it("leaves comparison deltas null when only one path has completed or fast.totalMs is zero", () => {
		const slowOnly = compareRuns([makeSlow("slow-1", 1_000, 4_000, 150)]);
		expect(slowOnly.fast).toBeNull();
		expect(slowOnly.slow?.runId).toBe("slow-1");
		expect(slowOnly.savedMs).toBeNull();
		expect(slowOnly.speedupRatio).toBeNull();
		expect(slowOnly.savedNeurons).toBeNull();

		const fastZero = projectRun(
			"fast-0",
			"complete",
			[
				check("kedb", "source", true, 2_000, "kedb"),
				check("decide", "outcome_proposed", true, 2_000),
				check("apply", "permission", true, 2_000),
				check("verify", "healing_verified", true, 2_000),
			],
			kedbProposal,
			0,
			null,
			null,
			2_000,
		);
		const zeroFast = compareRuns([makeSlow("slow-1", 1_000, 4_000, 150), fastZero]);
		expect(zeroFast.savedMs).toBe(4_000);
		expect(zeroFast.speedupRatio).toBeNull();
		expect(zeroFast.savedNeurons).toBe(150);
	});
});
