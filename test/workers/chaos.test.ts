import { SELF, env, evictDurableObject, runInDurableObject } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { BURST_SIZE, buildBurst } from "../../src/core/chaos";
import type { ChaosResult, ConsoleEvent, ConsoleState } from "../../src/index";
import { FAILURE_TYPES, FAILURES, Pcg32 } from "../../src/core/seed";

const BASE = "https://triage.test";
const NOW = Date.UTC(2026, 11, 13, 12);

function post(path: string): Promise<Response> {
	return SELF.fetch(`${BASE}${path}`, { method: "POST" });
}

async function getState(): Promise<ConsoleState> {
	const res = await SELF.fetch(`${BASE}/api/state`);
	expect(res.status).toBe(200);
	return res.json();
}

/** Replaces the numbers in a log message so two lines compare by template. */
function template(message: string): string {
	return message.replace(/[\d.]+/g, "#");
}

/** A burst body is "<timestamp> <level> <message>". */
function bodyTemplate(body: string): string {
	return template(body.replace(/^\S+ \S+ /, ""));
}

describe("chaos bursts", () => {
	it("are repeatable for the same failure type, burst number and clock, and differ for the next burst", () => {
		expect(buildBurst("db_pool_exhaustion", 7, NOW)).toEqual(buildBurst("db_pool_exhaustion", 7, NOW));
		const next = buildBurst("db_pool_exhaustion", 8, NOW).map((d) => d.body);
		expect(next).not.toEqual(buildBurst("db_pool_exhaustion", 7, NOW).map((d) => d.body));
	});

	it("are distinct per failure type and look like an escalating incident", () => {
		const seedTemplates = new Map<string, string>();
		for (const failureType of FAILURE_TYPES) {
			const f = FAILURES[failureType];
			for (const service of f.services) {
				for (const line of f.logLines) seedTemplates.set(template(line(new Pcg32(1n, 1n), service)[1]), failureType);
			}
		}

		const templatesByType = FAILURE_TYPES.map((failureType, i) => {
			const burst = buildBurst(failureType, i + 1, NOW);
			expect(burst).toHaveLength(BURST_SIZE);
			const failing = burst.filter((d) => d.failureType === failureType);
			expect(failing.length).toBeGreaterThanOrEqual(BURST_SIZE * 0.75);
			expect(burst.every((d) => d.failureType === failureType || d.failureType === null)).toBe(true);
			for (const doc of burst) {
				expect(doc.id.startsWith("chaos-")).toBe(true);
				expect(doc.kind).toBe("log");
				expect(doc.createdAtMs).toBeLessThanOrEqual(NOW);
				expect(doc.body.startsWith(new Date(doc.createdAtMs).toISOString())).toBe(true);
			}
			// Timestamps rise through the burst, and errors appear once it has escalated.
			const times = burst.map((d) => d.createdAtMs);
			expect(times).toEqual([...times].sort((a, b) => a - b));
			expect(burst.slice(0, 6).some((d) => d.title.endsWith("ERROR"))).toBe(false);
			expect(burst.some((d) => d.title.endsWith("ERROR"))).toBe(true);
			// Every failing line uses one of the seed's log templates for the same failure type, so M4 search links it to that type.
			for (const doc of failing) expect(seedTemplates.get(bodyTemplate(doc.body)), doc.body).toBe(failureType);
			return new Set(failing.map((d) => bodyTemplate(d.body)));
		});

		for (let a = 0; a < templatesByType.length; a++) {
			for (let b = a + 1; b < templatesByType.length; b++) {
				expect([...templatesByType[a]].filter((t) => templatesByType[b].has(t))).toEqual([]);
			}
		}
	});
});

describe("chaos, health and reset routes", () => {
	beforeEach(async () => {
		expect((await post("/api/reset")).status).toBe(200);
	});

	it("starts HEALTHY with the 278 seed documents", async () => {
		const state = await getState();
		expect(state.health.status).toBe("HEALTHY");
		expect(state.health.failureType).toBeNull();
		expect(state.docCount).toBe(278);
		expect(state.logs).toEqual([]);
	});

	it("each chaos button writes its own burst, marks DEGRADED and refuses a second press with 409", async () => {
		const seen = new Set<string>();
		for (const failureType of FAILURE_TYPES) {
			const res = await post(`/api/chaos/${failureType}`);
			expect(res.status).toBe(200);
			const result: ChaosResult = await res.json();
			if (!result.ok) throw new Error("chaos press was refused");
			expect(result.lines).toBe(BURST_SIZE);
			expect(result.state.health).toMatchObject({ status: "DEGRADED", failureType });
			expect(result.state.docCount).toBe(278 + BURST_SIZE);
			expect(result.state.byKind.log).toBe(250 + BURST_SIZE);
			const bodies = result.state.logs.map((l) => l.body).join("\n");
			expect(seen.has(bodies)).toBe(false);
			seen.add(bodies);

			const again = await post(`/api/chaos/${FAILURE_TYPES[0]}`);
			expect(again.status).toBe(409);
			expect(await post("/api/reset").then((r) => r.status)).toBe(200);
		}
	});

	it("chaos logs are searchable, and Reset removes them and returns to 278 documents and HEALTHY", async () => {
		const result: ChaosResult = await post("/api/chaos/oom_memory_leak").then((r) => r.json());
		if (!result.ok) throw new Error("chaos press was refused");
		const stub = env.MY_DURABLE_OBJECT.getByName("triage");
		const hits = await stub.search("OOMKilled heap", 20, "log");
		expect(hits.some((h) => h.id.startsWith("chaos-"))).toBe(true);

		const reset: ConsoleState = await post("/api/reset").then((r) => r.json());
		expect(reset.health.status).toBe("HEALTHY");
		expect(reset.docCount).toBe(278);
		expect(reset.byKind).toEqual({ runbook: 8, postmortem: 20, log: 250 });
		expect(reset.logs).toEqual([]);
		expect((await stub.search("OOMKilled heap", 20, "log")).some((h) => h.id.startsWith("chaos-"))).toBe(false);
		expect((await stub.debugStats()).docCount).toBe(278);
	});

	it("DEGRADED and the burst survive eviction", async () => {
		await post("/api/chaos/upstream_502_cascade");
		const stub = env.MY_DURABLE_OBJECT.getByName("triage");
		const before = await stub.debugStats();
		await evictDurableObject(stub);

		const state = await getState();
		expect(state.health).toMatchObject({ status: "DEGRADED", failureType: "upstream_502_cascade" });
		expect(state.docCount).toBe(278 + BURST_SIZE);
		expect(state.logs).toHaveLength(BURST_SIZE);
		expect((await stub.debugStats()).hydratedAt).not.toBe(before.hydratedAt);
		expect((await post("/api/chaos/oom_memory_leak")).status).toBe(409);
	});

	it("keeps only the newest 200 chaos rows", async () => {
		const stub = env.MY_DURABLE_OBJECT.getByName("triage");
		// Healing arrives in M5; until then, Reset would delete the rows, so clear health directly between presses.
		const presses = Math.ceil(200 / BURST_SIZE) + 1;
		let lastBurst = 0;
		for (let i = 0; i < presses; i++) {
			const result = await stub.chaos(FAILURE_TYPES[i % FAILURE_TYPES.length]);
			if (!result.ok) throw new Error("chaos press was refused");
			lastBurst = result.burst;
			await setHealthy(stub);
		}
		const stats = await stub.debugStats();
		expect(stats.docCount).toBe(278 + 200);
		expect(stats.byKind.log).toBe(250 + 200);
		const state = await stub.state();
		expect(state.logs.at(-1)?.id).toBe(`chaos-${String(lastBurst).padStart(6, "0")}-${BURST_SIZE}`);
	});

	it("rejects unknown failure types and wrong methods", async () => {
		expect((await post("/api/chaos/disk_full")).status).toBe(404);
		const get = await SELF.fetch(`${BASE}/api/chaos/oom_memory_leak`);
		expect(get.status).toBe(405);
		expect(get.headers.get("Allow")).toBe("POST");
		expect((await SELF.fetch(`${BASE}/api/reset`)).status).toBe(405);
		expect((await post("/api/state")).status).toBe(405);
		expect((await SELF.fetch(`${BASE}/api/ws`)).status).toBe(426);
	});
});

describe("console WebSocket", () => {
	it("sends a snapshot on connect, then health and logs events for a chaos press and a reset", async () => {
		await post("/api/reset");
		const res = await SELF.fetch(`${BASE}/api/ws`, { headers: { Upgrade: "websocket" } });
		expect(res.status).toBe(101);
		const ws = res.webSocket;
		if (ws === null) throw new Error("no WebSocket in the upgrade response");
		const events: ConsoleEvent[] = [];
		const waiters: (() => void)[] = [];
		ws.addEventListener("message", (e) => {
			if (typeof e.data === "string" && e.data !== "pong") events.push(JSON.parse(e.data));
			waiters.splice(0).forEach((w) => w());
		});
		ws.accept();
		const waitFor = async (n: number) => {
			while (events.length < n) await new Promise<void>((resolve) => waiters.push(resolve));
		};

		await waitFor(1);
		expect(events[0]).toMatchObject({ type: "snapshot", state: { health: { status: "HEALTHY" }, docCount: 278 } });

		await post("/api/chaos/db_pool_exhaustion");
		await waitFor(3);
		expect(events[1]).toMatchObject({ type: "health", health: { status: "DEGRADED", failureType: "db_pool_exhaustion" }, docCount: 278 + BURST_SIZE, byKind: { log: 250 + BURST_SIZE } });
		const logs = events[2];
		if (logs.type !== "logs") throw new Error(`expected logs, got ${logs.type}`);
		expect(logs.replace).toBe(false);
		expect(logs.lines).toHaveLength(BURST_SIZE);

		await post("/api/reset");
		await waitFor(5);
		expect(events[3]).toMatchObject({ type: "health", health: { status: "HEALTHY" }, docCount: 278 });
		expect(events[4]).toEqual({ type: "logs", replace: true, lines: [] });
		ws.close(1000, "done");
	});
});

async function setHealthy(stub: ReturnType<typeof env.MY_DURABLE_OBJECT.getByName>): Promise<void> {
	await runInDurableObject(stub, (_instance, state) => {
		state.storage.sql.exec("UPDATE health SET status = 'HEALTHY', failure_type = NULL WHERE id = 1");
	});
}
