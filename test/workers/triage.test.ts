import { SELF, env, evictDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { DebugStats, SearchHit } from "../../src/index";

interface SearchResponse {
	query: string;
	kind: string | null;
	count: number;
	results: SearchHit[];
}

describe("triage worker HTTP and Durable Object contract", () => {
	it("seeds 278 documents into SQLite and hydrates LuxCore", async () => {
		const res = await SELF.fetch("https://triage.test/api/debug/stats");
		expect(res.status).toBe(200);
		const stats = (await res.json()) as DebugStats;
		expect(stats.docCount).toBe(278);
		expect(stats.byKind).toEqual({ runbook: 8, postmortem: 20, log: 250 });
		expect(stats.heapBytes).toBeGreaterThan(0);
		expect(Number.isFinite(stats.hydrateMs)).toBe(true);
		expect(Number.isNaN(Date.parse(stats.hydratedAt))).toBe(false);
	});

	it("ranks relevant runbooks and supports kind and limit filters", async () => {
		const res = await SELF.fetch("https://triage.test/api/search?q=pgbouncer+cl_waiting&kind=runbook&limit=2");
		expect(res.status).toBe(200);
		const data = (await res.json()) as SearchResponse;
		expect(data.query).toBe("pgbouncer cl_waiting");
		expect(data.kind).toBe("runbook");
		expect(data.count).toBeGreaterThan(0);
		expect(data.count).toBeLessThanOrEqual(2);
		expect(data.results[0].id).toBe("rb-db-pgbouncer-saturation");
		expect(data.results[0].rank).toBe(1);
		expect(data.results[0].snippet).toContain("**");
		for (const hit of data.results) {
			expect(hit.kind).toBe("runbook");
		}
	});

	it("filters log documents by kind", async () => {
		const res = await SELF.fetch("https://triage.test/api/search?q=OOMKilled&kind=log&limit=3");
		expect(res.status).toBe(200);
		const data = (await res.json()) as SearchResponse;
		expect(data.count).toBeGreaterThan(0);
		expect(data.count).toBeLessThanOrEqual(3);
		for (const hit of data.results) {
			expect(hit.kind).toBe("log");
		}
	});

	it("rejects invalid query parameters with 400", async () => {
		const badUrls = [
			"https://triage.test/api/search",
			"https://triage.test/api/search?q=%20%20",
			`https://triage.test/api/search?q=${"a".repeat(257)}`,
			"https://triage.test/api/search?q=oom&limit=0",
			"https://triage.test/api/search?q=oom&limit=21",
			"https://triage.test/api/search?q=oom&limit=abc",
			"https://triage.test/api/search?q=oom&limit=1.5",
			"https://triage.test/api/search?q=oom&kind=invalid",
		];
		for (const url of badUrls) {
			const res = await SELF.fetch(url);
			expect(res.status, url).toBe(400);
			const body = (await res.json()) as { error?: string };
			expect(typeof body.error, url).toBe("string");
		}
	});

	it("returns 404 for unknown API paths and 405 for non-GET methods", async () => {
		const notFound = await SELF.fetch("https://triage.test/api/does-not-exist");
		expect(notFound.status).toBe(404);

		const wrongMethod = await SELF.fetch("https://triage.test/api/search?q=oom", { method: "POST" });
		expect(wrongMethod.status).toBe(405);
		expect(wrongMethod.headers.get("Allow")).toBe("GET");
	});

	it("persists upserted documents across Durable Object eviction and re-hydration", async () => {
		const stub = env.MY_DURABLE_OBJECT.getByName("triage");
		const before = await stub.debugStats();

		await stub.upsertDocument({
			id: "rb-eviction-canary",
			kind: "runbook",
			failureType: null,
			title: "Canary runbook",
			body: "Unique canary token xylophonecanary for SQLite hydration verification.",
			createdAtMs: Date.UTC(2026, 11, 1),
		});

		await evictDurableObject(stub);

		const after = await stub.debugStats();
		expect(after.docCount).toBe(before.docCount + 1);
		expect(after.byKind.runbook).toBe(before.byKind.runbook + 1);
		expect(after.hydratedAt).not.toBe(before.hydratedAt);

		const hits = await stub.search("xylophonecanary", 5, "runbook");
		expect(hits.length).toBe(1);
		expect(hits[0].id).toBe("rb-eviction-canary");
	});
});
