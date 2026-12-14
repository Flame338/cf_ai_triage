import { evictDurableObject, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { ConsoleEvent } from "../../src/index";
import { LEASE_MS } from "../../src/core/lease";
import { sandbox, sessionId, visit } from "./session";

const BASE = "https://triage.test";

async function listen(sid: ReturnType<typeof sessionId>) {
	const res = await visit(`${BASE}/api/ws`, { headers: { Upgrade: "websocket" } }, sid);
	const ws = res.webSocket;
	if (ws === null) throw new Error("no WebSocket in the upgrade response");
	const events: ConsoleEvent[] = [];
	const waiters: (() => void)[] = [];
	ws.addEventListener("message", (e) => {
		if (typeof e.data === "string" && e.data !== "pong") events.push(JSON.parse(e.data));
		waiters.splice(0).forEach((w) => w());
	});
	ws.accept();
	const waitFor = async (match: (e: ConsoleEvent) => boolean) => {
		while (!events.some(match)) await new Promise<void>((resolve) => waiters.push(resolve));
	};
	await waitFor((e) => e.type === "snapshot");
	return { ws, events, waitFor };
}

const learned = (id: string) => ({
	id,
	kind: "postmortem" as const,
	failureType: "db_pool_exhaustion" as const,
	title: "Learned pool fix",
	body: "mutationcanary generated remediation run",
	createdAtMs: Date.UTC(2026, 11, 1),
});

describe("the write path", () => {
	it("forgetPostmortem drops the document from search and announces the new counts", async () => {
		const sid = sessionId("00000000-0000-4000-8000-0000000000a1");
		const stub = sandbox(sid);
		await stub.upsertDocument(learned("pm-learned-mutation"));
		expect((await stub.search("mutationcanary", 5, "postmortem")).map((h) => h.id)).toEqual(["pm-learned-mutation"]);

		const { ws, events, waitFor } = await listen(sid);
		const before = (await stub.state()).docCount;
		expect(await stub.forgetPostmortem("pm-learned-mutation")).toBe("deleted");
		await waitFor((e) => e.type === "health");
		expect(events.find((e) => e.type === "health")).toMatchObject({ docCount: before - 1 });
		expect(await stub.search("mutationcanary", 5, "postmortem")).toEqual([]);
		expect(await stub.forgetPostmortem("pm-learned-mutation")).toBe("not_found");
		expect(await stub.forgetPostmortem("rb-db-pool-exhaustion")).toBe("not_generated");
		ws.close();
	});

	it("setKillSwitch announces the change to every console", async () => {
		const sid = sessionId("00000000-0000-4000-8000-0000000000a2");
		const stub = sandbox(sid);
		const { ws, events, waitFor } = await listen(sid);
		expect(await stub.setKillSwitch(true)).toBe(true);
		await waitFor((e) => e.type === "killSwitch");
		expect(events.find((e) => e.type === "killSwitch")).toMatchObject({ enabled: true });
		expect(await stub.killSwitch()).toBe(true);
		await stub.setKillSwitch(false);
		ws.close();
	});

	it("rolls back the write and skips the index and the broadcast when the write throws", async () => {
		const sid = sessionId("00000000-0000-4000-8000-0000000000a3");
		const stub = sandbox(sid);
		const { ws, events } = await listen(sid);
		const seen = events.length;
		await runInDurableObject(stub, (instance, state) => {
			const writes = instance["writes"]; const mutate = writes.mutate.bind(writes) as (write: (sql: SqlStorage) => never, touched: () => object) => never;
			expect(() =>
				mutate(
					(sql) => {
						sql.exec("UPDATE controls SET kill_switch = 1");
						throw new Error("write failed");
					},
					() => ({ announce: [], events: [{ type: "killSwitch", enabled: true }] }),
				),
			).toThrow("write failed");
			expect(state.storage.sql.exec<{ kill_switch: number }>("SELECT kill_switch FROM controls").one().kill_switch).toBe(0);
		});
		expect(events.length).toBe(seen);
		ws.close();
	});

	it("search renews the lease like every other call", async () => {
		const sid = sessionId("00000000-0000-4000-8000-0000000000a4");
		const stub = sandbox(sid);
		await stub.state();
		await runInDurableObject(stub, (_instance, state) => state.storage.setAlarm(Date.now() + 3_600_000));
		await evictDurableObject(stub);
		const lowered = await runInDurableObject(stub, (_instance, state) => state.storage.getAlarm());
		expect(lowered).toBeLessThan(Date.now() + 2 * 3_600_000);

		await stub.search("heap", 1, null);
		const renewed = await runInDurableObject(stub, (_instance, state) => state.storage.getAlarm());
		expect(renewed).toBeGreaterThan(Date.now() + LEASE_MS - 60_000);
	});
});
