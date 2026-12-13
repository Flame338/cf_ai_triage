import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";

const BASE = "https://triage.test";

describe("GET /api/documents/:id", () => {
	it("returns a seeded runbook with its full body", async () => {
		const res = await SELF.fetch(`${BASE}/api/documents/rb-db-pool-exhaustion`);
		expect(res.status).toBe(200);
		const doc = (await res.json()) as { id: string; kind: string; failureType: string | null; body: string };
		expect(doc).toMatchObject({ id: "rb-db-pool-exhaustion", kind: "runbook", failureType: "db_pool_exhaustion" });
		expect(doc.body.length).toBeGreaterThan(0);
	});

	it("answers 404 for an unknown id and 405 for other methods", async () => {
		expect((await SELF.fetch(`${BASE}/api/documents/nope`)).status).toBe(404);
		const res = await SELF.fetch(`${BASE}/api/documents/rb-db-pool-exhaustion`, { method: "DELETE" });
		expect(res.status).toBe(405);
		expect(res.headers.get("Allow")).toBe("GET");
	});
});
