import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { createHandler } from "../../src/index";
import { signed, SID } from "./session";

const BASE = "https://triage.test";

/** A limiter that refuses everything and records the keys it was asked about. */
function refusing() {
	const keys: string[] = [];
	return { keys, limit: async ({ key }: { key: string }) => (keys.push(key), { success: false }) };
}

const handler = createHandler(() => async () => {
	throw new Error("the model must not be called");
});

async function expect429(res: Response) {
	expect(res.status).toBe(429);
	expect(res.headers.get("Retry-After")).toBe("60");
	const body = (await res.json()) as { error: string; retryAfterSeconds: number };
	expect(body.error).toMatch(/too many/);
	expect(body.retryAfterSeconds).toBe(60);
}

describe("local rate limits", () => {
	it.each([
		["/api/chat", { method: "POST", body: JSON.stringify({ message: "why?" }) }],
		["/api/chat/stream", { method: "POST", body: JSON.stringify({ messages: [] }) }],
		["/api/remediations", { method: "POST" }],
	])("AI_LIMITER refuses %s by sid", async (path, init) => {
		const limiter = refusing();
		await expect429(await handler.fetch(await signed(`${BASE}${path}`, init), { ...env, AI_LIMITER: limiter }));
		expect(limiter.keys).toEqual([SID]);
	});

	it.each([
		["/api/chaos/oom_memory_leak", "POST", undefined],
		["/api/reset", "POST", undefined],
		["/api/kill-switch", "POST", JSON.stringify({ enabled: true })],
		["/api/remediations/any-run/approval", "POST", JSON.stringify({ approved: true, by: "x" })],
		["/api/known-errors", "DELETE", undefined],
		["/api/postmortems/pm-learned-x", "DELETE", undefined],
	])("WRITE_LIMITER refuses %s by sid", async (path, method, body) => {
		const limiter = refusing();
		await expect429(await handler.fetch(await signed(`${BASE}${path}`, { method, body }), { ...env, WRITE_LIMITER: limiter }));
		expect(limiter.keys).toEqual([SID]);
	});

	it("leaves reads alone when the write and AI limiters refuse", async () => {
		const res = await handler.fetch(await signed(`${BASE}/api/state`), { ...env, WRITE_LIMITER: refusing(), AI_LIMITER: refusing() });
		expect(res.status).toBe(200);
	});

	it("SANDBOX_LIMITER caps new sandboxes per CF-Connecting-IP and mints nothing when it refuses", async () => {
		const limiter = refusing();
		const request = new Request(`${BASE}/api/state`, { headers: { "CF-Connecting-IP": "203.0.113.9" } });
		const res = await handler.fetch(request, { ...env, SANDBOX_LIMITER: limiter });
		expect(res.headers.get("Set-Cookie")).toBeNull();
		await expect429(res);
		expect(limiter.keys).toEqual(["203.0.113.9"]);

		// A visitor who already holds a signed cookie never reaches it.
		const known = await handler.fetch(await signed(`${BASE}/api/state`), { ...env, SANDBOX_LIMITER: refusing() });
		expect(known.status).toBe(200);
	});
});
