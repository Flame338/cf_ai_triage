import { describe, expect, it } from "vitest";
import { searchQueryFor, summarizeTelemetry } from "../../src/core/diagnosis";
import {
	buildVariantPrompt,
	createOfflineMockRunner,
	evaluateDiagnosisSuite,
	evaluateKedbThresholds,
	formatEvalMarkdown,
	retrieveOfflineEvidence,
	type EvalReport,
	type PromptVariant,
} from "../../src/core/eval";
import { buildBaselineKedb, buildEvalCases, expectedActionFor, type CaseCategory } from "../../src/core/eval-cases";
import { buildCorpus } from "../../src/core/real-target";
import { FAILURE_TYPES } from "../../src/core/seed";
import { templateSet } from "../../src/core/templates";

describe("eval-cases", () => {
	it("builds deterministic eval cases with exact category counts", () => {
		const a = buildEvalCases();
		const b = buildEvalCases();
		expect(a).toEqual(b);
		expect(a).toHaveLength(17);

		const counts: Record<CaseCategory, number> = { clean: 0, dropout: 0, noisy: 0, mixed: 0, unknown: 0 };
		for (const c of a) counts[c.category]++;
		expect(counts).toEqual({ clean: 7, dropout: 3, noisy: 3, mixed: 2, unknown: 2 });

		const clean = a.filter((c) => c.category === "clean");
		expect(clean.map((c) => c.failureType)).toEqual([...FAILURE_TYPES]);
		for (const c of clean) {
			expect(c.lines).toHaveLength(4);
			expect(templateSet(c.lines.map((l) => l.body))).toHaveLength(4);
			expect(c.expectKedbHit).toBe(true);
			expect(c.expectedAction).toBe(expectedActionFor(c.failureType!));
		}

		for (const c of a.filter((x) => x.category === "dropout")) {
			expect(c.lines).toHaveLength(2);
			expect(c.expectKedbHit).toBe(true);
		}
		for (const c of a.filter((x) => x.category === "noisy")) {
			expect(c.lines).toHaveLength(12);
			expect(c.lines.filter((l) => l.title.endsWith("INFO"))).toHaveLength(8);
			expect(c.expectKedbHit).toBe(true);
		}
		for (const c of a.filter((x) => x.category === "mixed" || x.category === "unknown")) {
			expect(c.expectKedbHit).toBe(false);
			expect(c.expectedAction).toBeNull();
			expect(c.expectedRunbookId).toBeNull();
		}
	});
});

describe("KEDB threshold sweep & offline retrieval", () => {
	const cases = buildEvalCases();
	const baseline = buildBaselineKedb(cases);
	const corpus = buildCorpus();

	it("achieves perfect precision and recall at default (0.4, 0.6) and drops recall at (0.6, 0.8)", () => {
		const results = evaluateKedbThresholds(cases, baseline, [
			{ jaccard: 0.4, containment: 0.6 },
			{ jaccard: 0.6, containment: 0.8 },
		]);
		expect(results[0]).toMatchObject({
			tp: 13,
			fp: 0,
			fn: 0,
			tn: 4,
			precision: 1,
			recall: 1,
			f1: 1,
			falseMatchRate: 0,
		});
		expect(results[1].recall).toBeLessThan(1);
		expect(results[1].fn).toBe(3);
	});

	it("retrieves the expected runbook for every known failure case", () => {
		for (const c of cases.filter((x) => x.expectedRunbookId !== null)) {
			const telemetry = summarizeTelemetry({ status: "DEGRADED", failureType: c.failureType, startedAtMs: 0 }, c.lines);
			const evidence = retrieveOfflineEvidence(searchQueryFor(telemetry), corpus);
			expect(evidence.some((e) => e.id === c.expectedRunbookId)).toBe(true);
		}
	});

	it("formats prompt variants cleanly", () => {
		const c = cases[0];
		const telemetry = summarizeTelemetry({ status: "DEGRADED", failureType: c.failureType, startedAtMs: 0 }, c.lines);
		const evidence = retrieveOfflineEvidence(searchQueryFor(telemetry), corpus);
		const strictPrompt = buildVariantPrompt(telemetry, evidence, "strict_citations");
		expect(strictPrompt[0].content).toContain("set confidence <= 0.35");

		const compactPrompt = buildVariantPrompt(telemetry, evidence, "compact");
		expect(compactPrompt[1].content.length).toBeLessThan(buildVariantPrompt(telemetry, evidence, "default")[1].content.length);
	});
});

describe("diagnosis suite evaluation & markdown report", () => {
	const cases = buildEvalCases();
	const corpus = buildCorpus();

	it("evaluates accurate, retry_once, and hallucinated_citation runners", async () => {
		const accurate = await evaluateDiagnosisSuite(cases, corpus, createOfflineMockRunner("accurate"), "default", "offline:accurate");
		expect(accurate).toMatchObject({
			totalCases: 17,
			passedCases: 17,
			actionAccuracy: 1,
			retryRate: 4 / 17,
			citationFaithfulness: 1,
		});
		expect(accurate.totalNeurons).toBeGreaterThan(0);

		const retry = await evaluateDiagnosisSuite(cases, corpus, createOfflineMockRunner("retry_once"), "strict_citations", "offline:retry_once");
		expect(retry.retryRate).toBe(1);
		expect(retry.retryRate).toBeGreaterThan(accurate.retryRate);
		expect(retry.actionAccuracy).toBe(1);
		expect(retry.citationFaithfulness).toBe(1);

		const hallucinated = await evaluateDiagnosisSuite(cases, corpus, createOfflineMockRunner("hallucinated_citation"), "compact", "offline:hallucinated");
		expect(hallucinated.citationFaithfulness).toBeLessThan(1);
		expect(hallucinated.passedCases).toBeLessThan(17);
	});

	it("formats a markdown report with KEDB and diagnosis tables", async () => {
		const variant: PromptVariant = "default";
		const suite = await evaluateDiagnosisSuite(cases, corpus, createOfflineMockRunner("accurate"), variant, "offline:accurate");
		const report: EvalReport = {
			generatedAt: "2026-12-18T12:00:00.000Z",
			caseCount: cases.length,
			kedbSweep: evaluateKedbThresholds(cases, buildBaselineKedb(cases), [{ jaccard: 0.4, containment: 0.6 }]),
			diagnosisSuites: [suite],
		};
		const md = formatEvalMarkdown(report);
		expect(md).toContain("# Diagnosis & KEDB Eval Report");
		expect(md).toContain("## KEDB Threshold Sweep");
		expect(md).toContain("## Diagnosis Suite Comparison");
		expect(md).toContain("| offline:accurate | default | 17 | 17 | 1.000 | 0.235 | 1.000 |");
	});
});
