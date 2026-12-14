import { describe, expect, it } from "vitest";
import { BURST_SIZE, buildBurst, buildPostActionLines, burstIdPrefix, type PostActionScenario } from "../../src/core/chaos";
import { SIMULATED_FAILURE_TYPES } from "../../src/core/seed";

const NOW = Date.UTC(2026, 0, 1);
const level = (body: string) => body.split(" ")[1];

describe("burstIdPrefix", () => {
	it("pads the burst number to six digits", () => {
		expect(burstIdPrefix(7)).toBe("chaos-000007-");
		expect(burstIdPrefix(1234567)).toBe("chaos-1234567-");
	});
});

describe.each(SIMULATED_FAILURE_TYPES)("buildBurst(%s)", (failureType) => {
	const docs = buildBurst(failureType, 3, NOW);

	it("writes BURST_SIZE log lines with sequential ids", () => {
		expect(docs).toHaveLength(BURST_SIZE);
		expect(docs.map((d) => d.id)).toEqual(Array.from({ length: BURST_SIZE }, (_, i) => `chaos-000003-${String(i + 1).padStart(2, "0")}`));
		expect(docs.every((d) => d.kind === "log")).toBe(true);
	});

	it("replays exactly for the same inputs and differs for the next burst", () => {
		expect(buildBurst(failureType, 3, NOW)).toEqual(docs);
		expect(buildBurst(failureType, 4, NOW).map((d) => d.body)).not.toEqual(docs.map((d) => d.body));
	});

	it("spreads lines over the 90 seconds before now, in order", () => {
		const times = docs.map((d) => d.createdAtMs);
		expect(times[0]).toBeGreaterThanOrEqual(NOW - BURST_SIZE * 3_000);
		expect(times.at(-1)).toBeLessThan(NOW);
		expect([...times].sort((a, b) => a - b)).toEqual(times);
		for (const d of docs) expect(d.body.startsWith(new Date(d.createdAtMs).toISOString())).toBe(true);
	});

	it("opens without errors and tags failure lines, leaving healthy INFO lines untagged", () => {
		expect(docs.slice(0, 6).map((d) => d.failureType)).toEqual(Array(6).fill(failureType));
		expect(docs.slice(0, 6).some((d) => level(d.body) === "ERROR")).toBe(false);
		for (const d of docs.filter((d) => d.failureType === null)) expect(level(d.body)).toBe("INFO");
		expect(docs.filter((d) => d.failureType === failureType).length).toBeGreaterThan(BURST_SIZE / 2);
	});
});

describe("buildPostActionLines", () => {
	const lines = (scenario: PostActionScenario) => buildPostActionLines({ failureType: "upstream_502_cascade", burst: 9, runId: "run-1", scenario, appliedAtMs: NOW });

	it("logs nothing when silent", () => {
		expect(lines("silent")).toEqual([]);
	});

	it("logs six lines 1 ms apart just after the fix, inside the burst's id range", () => {
		for (const scenario of ["heals", "persists"] as const) {
			const docs = lines(scenario);
			expect(docs.map((d) => d.createdAtMs)).toEqual([1, 2, 3, 4, 5, 6].map((i) => NOW + i));
			expect(docs.map((d) => d.id)).toEqual([1, 2, 3, 4, 5, 6].map((i) => `chaos-000009-post-run-1-0${i}`));
		}
	});

	it("heals with untagged INFO lines and persists with tagged WARN or ERROR lines", () => {
		for (const d of lines("heals")) expect([d.failureType, level(d.body)]).toEqual([null, "INFO"]);
		for (const d of lines("persists")) {
			expect(d.failureType).toBe("upstream_502_cascade");
			expect(level(d.body)).not.toBe("INFO");
		}
	});

	it("is deterministic per run, so a retried step rewrites the same rows", () => {
		expect(lines("persists")).toEqual(lines("persists"));
	});
});
