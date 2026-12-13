import { SELF, env, runInDurableObject } from "cloudflare:test";
import { insertRemediation, selectLatestRunOutcome } from "../../src/store/audit";
import { beforeEach, describe, expect, it } from "vitest";
import { createHandler, type ConsoleEvent } from "../../src/index";
import type { ChatEntry, VerifiedReply } from "../../src/core/chat";
import type { ChatMessage, ModelRunner } from "../../src/core/diagnosis";
import type { Evidence } from "../../src/core/diagnosis";

const BASE = "https://triage.test";

interface ChatResponse extends VerifiedReply {
	sources: Evidence[];
	messages: ChatEntry[];
}

/** A stand-in for Workers AI that records each prompt and answers from it. */
function fakeModel(answer: (prompt: ChatMessage[]) => unknown): ModelRunner & { prompts: ChatMessage[][] } {
	const prompts: ChatMessage[][] = [];
	const run = async (messages: ChatMessage[]) => {
		prompts.push(structuredClone(messages));
		return answer(messages);
	};
	return Object.assign(run, { prompts });
}

/** The ids the prompt listed inside <documents>, in order. */
function shownIds(prompt: ChatMessage[]): string[] {
	const block = prompt[prompt.length - 1].content.match(/<documents>([\s\S]*)<\/documents>/)?.[1] ?? "";
	return [...block.matchAll(/^\[([^\]]+)\]/gm)].map((m) => m[1]);
}

function ask(model: ModelRunner, body: unknown, method = "POST"): Promise<Response> {
	const request = new Request(`${BASE}/api/chat`, { method, body: method === "POST" ? JSON.stringify(body) : undefined });
	return createHandler(() => model).fetch(request, env);
}

function history(): Promise<ChatEntry[]> {
	return env.MY_DURABLE_OBJECT.getByName("triage")
		.chatContext("history")
		.then((c) => c.history);
}

async function listen() {
	const res = await SELF.fetch(`${BASE}/api/ws`, { headers: { Upgrade: "websocket" } });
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

describe("POST /api/chat", () => {
	beforeEach(async () => {
		expect((await SELF.fetch(`${BASE}/api/reset`, { method: "POST" })).status).toBe(200);
		expect((await SELF.fetch(`${BASE}/api/chaos/db_pool_exhaustion`, { method: "POST" })).status).toBe(200);
	});

	it("answers from retrieved runbooks, stores the turn and pushes it to the console", async () => {
		const { ws, events, waitFor } = await listen();
		const model = fakeModel((prompt) => `Terminate the idle transactions holding the pool [${shownIds(prompt)[0]}].`);

		const res = await ask(model, { message: "What now?" });
		expect(res.status).toBe(200);
		const body = (await res.json()) as ChatResponse;

		const [prompt] = model.prompts;
		const ids = shownIds(prompt);
		expect(ids.filter((id) => id.startsWith("rb-")).length).toBeGreaterThan(0);
		expect(ids.length).toBeLessThanOrEqual(5);
		expect(ids).toContain("rb-db-pool-exhaustion");
		expect(prompt[prompt.length - 1].content).toContain("health: DEGRADED (db_pool_exhaustion)");

		expect(body.citedIds).toEqual([ids[0]]);
		expect(body.droppedIds).toEqual([]);
		expect(body.sources.map((s) => s.id)).toEqual([ids[0]]);
		expect(body.messages.map((m) => [m.role, m.content])).toEqual([
			["user", "What now?"],
			["assistant", body.reply],
		]);

		expect((await history()).slice(-2)).toEqual(body.messages);
		await waitFor((e) => e.type === "chat");
		expect(events).toContainEqual({ type: "chat", replace: false, messages: body.messages });
		ws.close();

		const followUp = fakeModel(() => "Then watch cl_waiting fall.");
		await ask(followUp, { message: "And after that?" });
		expect(followUp.prompts[0].slice(-3, -1)).toEqual(body.messages.map((m) => ({ role: m.role, content: m.content })));
	});

	it("tells the model about the current incident's remediation, not the previous one's", async () => {
		const stub = env.MY_DURABLE_OBJECT.getByName("triage");
		await runInDurableObject(stub, (_instance, state) => {
			const sql = state.storage.sql;
			const { id } = sql.exec<{ id: string }>("SELECT id FROM incidents WHERE resolved_at IS NULL").one();
			insertRemediation(sql, { runId: "run-earlier", incidentId: id, actionId: "terminate_idle_transactions", appliedAtMs: Date.now(), approvedBy: "policy" });
		});
		const stateBlock = async () => {
			const model = fakeModel(() => "ok");
			expect((await ask(model, { message: "Did the fix work?" })).status).toBe(200);
			return model.prompts[0].at(-1)?.content.match(/<state>\n([\s\S]*?)\n<\/state>/)?.[1];
		};
		expect(await stateBlock()).toContain("latest remediation: run-earlier applied terminate_idle_transactions, verdict pending");

		const cited = (await (await ask(fakeModel(() => "Not yet; the verdict is pending [state]."), { message: "Did the fix work?" })).json()) as ChatResponse;
		expect(cited).toMatchObject({ reply: "Not yet; the verdict is pending [state].", citedIds: ["state"], droppedIds: [], sources: [] });

		expect((await SELF.fetch(`${BASE}/api/reset`, { method: "POST" })).status).toBe(200);
		expect((await SELF.fetch(`${BASE}/api/chaos/upstream_502_cascade`, { method: "POST" })).status).toBe(200);
		expect(await stateBlock()).toBe("health: DEGRADED (upstream_502_cascade)\nlatest remediation: none; nothing has been applied to this incident yet, so there is no fix to verify");
	});

		it("strips a citation the retrieval never returned", async () => {
		const model = fakeModel((prompt) => `Restart pgbouncer [rb-invented-fix] and drain sessions [${shownIds(prompt)[0]}].`);
		const res = await ask(model, { message: "How do I fix the database pool exhaustion?" });
		expect(res.status).toBe(200);
		const body = (await res.json()) as ChatResponse;
		const real = shownIds(model.prompts[0])[0];

		expect(body.droppedIds).toEqual(["rb-invented-fix"]);
		expect(body.citedIds).toEqual([real]);
		expect(body.reply).toBe(`Restart pgbouncer and drain sessions [${real}].`);
		const stored = (await history()).at(-1);
		expect(stored?.content).toBe(body.reply);
		expect(stored?.citedIds).toEqual([real]);
	});

	it("returns 503 and stores nothing when Workers AI fails", async () => {
		const before = await history();
		for (const model of [
			fakeModel(() => {
				throw new Error("AI quota exceeded");
			}),
			fakeModel(() => undefined),
		]) {
			const res = await ask(model, { message: "What now?" });
			expect(res.status).toBe(503);
			expect(await res.json()).toEqual({ error: "the assistant is unavailable; try again shortly" });
		}
		expect(await history()).toEqual(before);
	});

	it("keeps only the newest 20 rows", async () => {
		for (let i = 0; i < 11; i++) {
			expect((await ask(fakeModel(() => `answer ${i}`), { message: `question ${i}` })).status).toBe(200);
		}
		const rows = await history();
		expect(rows).toHaveLength(20);
		expect(rows[0].content).toBe("question 1");
		expect(rows.at(-1)?.content).toBe("answer 10");
	});

	it("forgets the conversation on Reset Demo and tells the console", async () => {
		expect((await ask(fakeModel(() => "an answer"), { message: "a question" })).status).toBe(200);
		expect(await history()).toHaveLength(2);
		const { ws, events, waitFor } = await listen();
		expect((await SELF.fetch(`${BASE}/api/reset`, { method: "POST" })).status).toBe(200);
		await waitFor((e) => e.type === "chat");
		expect(events).toContainEqual({ type: "chat", replace: true, messages: [] });
		expect(await history()).toEqual([]);
		ws.close();
	});

	it("rejects bad bodies and other methods", async () => {
		const model = fakeModel(() => "unused");
		for (const body of [{}, { message: "" }, { message: "a".repeat(501) }, { message: 7 }]) {
			expect((await ask(model, body)).status, JSON.stringify(body)).toBe(400);
		}
		const wrong = await ask(model, undefined, "GET");
		expect(wrong.status).toBe(405);
		expect(wrong.headers.get("Allow")).toBe("POST");
		expect(model.prompts).toHaveLength(0);
	});
});

describe("selectLatestRunOutcome", () => {
	it("returns the newest incident's latest run with its verdict, or pending, and nothing for a new incident", async () => {
		await runInDurableObject(env.MY_DURABLE_OBJECT.getByName("chat-outcome"), (_instance, state) => {
			const sql = state.storage.sql;
			expect(selectLatestRunOutcome(sql)).toBeNull();
			sql.exec("INSERT INTO incidents (id, status, summary, opened_at) VALUES ('inc-1', 'open', 'test', 1)");
			insertRemediation(sql, { runId: "run-a", incidentId: "inc-1", actionId: "rollback_last_deploy", approvedBy: "policy", appliedAtMs: 10 });
			sql.exec("INSERT INTO verifications (run_id, incident_id, verdict, lines, failing, created_at) VALUES ('run-a', 'inc-1', 'verified', 4, 0, 11)");
			expect(selectLatestRunOutcome(sql)).toEqual({ runId: "run-a", actionId: "rollback_last_deploy", appliedAtMs: 10, verdict: "verified" });
			insertRemediation(sql, { runId: "run-b", incidentId: "inc-1", actionId: "restart_pods", approvedBy: "ops", appliedAtMs: 20 });
			expect(selectLatestRunOutcome(sql)).toEqual({ runId: "run-b", actionId: "restart_pods", appliedAtMs: 20, verdict: null });
			sql.exec("INSERT INTO incidents (id, status, summary, opened_at) VALUES ('inc-2', 'open', 'next', 30)");
			expect(selectLatestRunOutcome(sql)).toBeNull();
		});
	});
});
