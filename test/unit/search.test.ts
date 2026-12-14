import { describe, expect, it } from "vitest";
import { rankSearchCandidates, type SearchCandidate } from "../../src/core/search";
import { collapseKeyOf } from "../../src/core/templates";

const log = (i: number, body: string, score: number, createdAtMs = 1_000 + i, title = "checkout-api ERROR"): SearchCandidate => ({
	id: `chaos-000001-${String(i).padStart(2, "0")}`,
	kind: "log",
	failureType: "bad_config_deploy",
	title,
	body,
	createdAtMs,
	score,
});

describe("search log collapsing and kind blending", () => {
	it("collapses identical error log lines into the newest representative hit and surfaces the runbook on unfiltered search", () => {
		const logs = Array.from({ length: 20 }, (_, i) =>
			log(i + 1, `2026-12-14T10:00:${String(i).padStart(2, "0")}.000Z ERROR GET /price failed: TypeError: config.discount.toFixed is not a function (config v2)`, 6.5 - i * 0.01, 1_000 + i),
		);
		const runbook: SearchCandidate = {
			id: "rb-bad-config-deploy",
			kind: "runbook",
			failureType: "bad_config_deploy",
			title: "Bad config deploy",
			body: "Symptoms: TypeError discount.toFixed is not a function...",
			createdAtMs: 100,
			score: 4.2,
		};
		const postmortem: SearchCandidate = {
			id: "pm-learned-1",
			kind: "postmortem",
			failureType: "bad_config_deploy",
			title: "Checkout pricing outage",
			body: "Config v2 caused TypeError discount.toFixed is not a function.",
			createdAtMs: 200,
			score: 4.5,
		};

		const results = rankSearchCandidates([...logs, postmortem, runbook], null, 20);
		expect(results).toHaveLength(3);
		expect(results.map((r) => r.id)).toEqual(["rb-bad-config-deploy", "pm-learned-1", "chaos-000001-20"]);
		expect(results[0].collapsedCount).toBeUndefined();
		expect(results[2].collapsedCount).toBe(20);
		expect(results[2].score).toBe(6.5);
	});

	it("collapses INFO log lines that differ only by timestamp or variable tokens", () => {
		const a = collapseKeyOf("checkout-api INFO", "2026-12-14T10:00:01.000Z INFO GET /price 200 (config v1)");
		const b = collapseKeyOf("checkout-api INFO", "2026-12-14T10:00:05.123Z INFO GET /price 200 (config v1)");
		expect(a).toBe(b);
	});

	it("preserves raw BM25 order on kind-filtered searches while still collapsing duplicate logs", () => {
		const candidates: SearchCandidate[] = [
			log(1, "2026-12-14T10:00:01.000Z ERROR GET /price failed: TypeError: boom (config v2)", 7.0, 1_001),
			log(2, "2026-12-14T10:00:02.000Z ERROR GET /price failed: TypeError: boom (config v2)", 6.9, 1_002),
			log(3, "2026-12-14T10:00:03.000Z ERROR GET /checkout failed: timeout 5000ms", 5.0, 1_003),
		];
		const results = rankSearchCandidates(candidates, "log", 20);
		expect(results.map((r) => [r.id, r.collapsedCount])).toEqual([
			["chaos-000001-02", 2],
			["chaos-000001-03", undefined],
		]);
	});

	it("respects the requested limit after collapsing and reranking", () => {
		const candidates: SearchCandidate[] = [
			log(1, "2026-12-14T10:00:01.000Z ERROR first failure", 5.0),
			log(2, "2026-12-14T10:00:02.000Z ERROR second failure", 4.5),
			{ id: "rb-1", kind: "runbook", failureType: null, title: "RB 1", body: "body", createdAtMs: 50, score: 3.0 },
		];
		const results = rankSearchCandidates(candidates, null, 2);
		expect(results.map((r) => r.id)).toEqual(["rb-1", "chaos-000001-01"]);
	});
});
