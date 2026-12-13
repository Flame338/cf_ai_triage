import { SELF, env, introspectWorkflowInstance, runInDurableObject } from "cloudflare:test";
import { insertRemediation, selectLatestRunOutcome } from "../../src/store/audit";
import { beforeEach, describe, expect, it } from "vitest";
import { createHandler, type ConsoleEvent, type ConsoleState } from "../../src/index";
import type { ChatEntry, VerifiedReply } from "../../src/core/chat";
import type { ChatMessage, ModelRunner } from "../../src/core/diagnosis";
import type { DiagnoseOutcome, Evidence } from "../../src/core/diagnosis";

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
		expect(body.messages[1]).toMatchObject({ citedIds: [ids[0]], droppedIds: [], sources: body.sources, held: null });
		expect(body.messages.map((m) => [m.role, m.content])).toEqual([
			["user", "What now?"],
			["assistant", body.reply],
		]);

		expect((await history()).slice(-2)).toEqual(body.messages);
		const state = (await (await SELF.fetch(`${BASE}/api/state`)).json()) as ConsoleState;
		expect(state.chat.slice(-2)).toEqual(body.messages);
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
		expect(stored?.droppedIds).toEqual(["rb-invented-fix"]);
		expect(stored?.sources.map((d) => d.id)).toEqual([real]);
	});

	it("gives the newest learned postmortem for the last incident's failure type a slot, after the fix has healed it", async () => {
		const stub = env.MY_DURABLE_OBJECT.getByName("triage");
		const unrelatedToQuestion = "Mitigation: drained idle sessions.";
		const learned = (id: string, failureType: "db_pool_exhaustion" | "upstream_502_cascade", createdAtMs: number) =>
			stub.upsertDocument({ id, kind: "postmortem", failureType, title: "generated", body: unrelatedToQuestion, createdAtMs });
		await learned("pm-learned-older", "db_pool_exhaustion", 1_000);
		await learned("pm-learned-newest", "db_pool_exhaustion", 2_000);
		await learned("pm-learned-other", "upstream_502_cascade", 3_000);
		expect((await SELF.fetch(`${BASE}/api/reset`, { method: "POST" })).status).toBe(200);

		const model = fakeModel(() => "Draining idle sessions fixed it [pm-learned-newest].");
		const res = await ask(model, { message: "what fixed the last pool exhaustion?" });
		expect(res.status).toBe(200);
		const body = (await res.json()) as ChatResponse;
		const postmortems = shownIds(model.prompts[0]).filter((id) => id.startsWith("pm-"));
		expect(postmortems).toHaveLength(2);
		expect(postmortems.at(-1)).toBe("pm-learned-newest");
		expect(postmortems).not.toContain("pm-learned-older");
		expect(postmortems).not.toContain("pm-learned-other");
		expect(body.citedIds).toEqual(["pm-learned-newest"]);
		expect(body.sources[0]).toMatchObject({ id: "pm-learned-newest", kind: "postmortem", failureType: "db_pool_exhaustion", snippet: unrelatedToQuestion });

		for (const id of ["pm-learned-older", "pm-learned-newest", "pm-learned-other"]) expect(await stub.forgetPostmortem(id)).toBe("deleted");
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

describe("approving a run from chat", () => {
	const rollback: DiagnoseOutcome = {
		status: "proposed",
		diagnosis: { actionId: "rollback_last_deploy", confidence: 0.99, summary: "Users see errors.", rootCause: "A test fault.", rationale: "Scripted for the test." },
		attempts: 1,
	};

	beforeEach(async () => {
		expect((await SELF.fetch(`${BASE}/api/kill-switch`, { method: "POST", body: JSON.stringify({ enabled: false }) })).status).toBe(200);
		expect((await SELF.fetch(`${BASE}/api/reset`, { method: "POST" })).status).toBe(200);
		await env.MY_DURABLE_OBJECT.getByName("triage").forgetKnownErrors();
		expect((await SELF.fetch(`${BASE}/api/chaos/oom_memory_leak`, { method: "POST" })).status).toBe(200);
	});

	it("holds the command, drops it on any other message, and applies the run once confirmed", async () => {
		await using instance = await introspectWorkflowInstance(env.REMEDIATION_WORKFLOW, "chat-run-1");
		await instance.modify(async (m) => {
			await m.disableRetryDelays();
			await m.disableSleeps();
			await m.mockStepResult({ name: "llama-diagnose" }, rollback);
		});
		await env.REMEDIATION_WORKFLOW.create({ id: "chat-run-1", params: {} });
		await instance.waitForStepResult({ name: "decide-approval" });

		const model = fakeModel(() => "Ask the on-call engineer [state].");
		const say = async (message: string) => {
			const res = await ask(model, { message });
			expect(res.status, message).toBe(200);
			return ((await res.json()) as ChatResponse).reply;
		};

		// Said in other words, the model answers and nothing is held.
		await say("yes approve it");
		expect(model.prompts).toHaveLength(1);
		expect(await say("confirm")).toContain("Nothing is waiting");
		expect(await say("approve")).toContain("Nothing was held or sent");
		expect(await say("approve no-such-run")).toContain("Nothing was held or sent");

		// A held command is dropped by any message that is not exactly "confirm".
		expect(await say("approve CHAT-RUN")).toContain("chat-run-1");
		await say("what does a rollback do?");
		expect(await say("confirm")).toContain("Nothing is waiting");

		const echo = await say("Approve chat-run");
		expect(echo).toContain("chat-run-1");
		expect(echo).toContain("rollback_last_deploy");
		expect(echo).toContain("scope:");
		// Only the two messages that were not commands reached the model.
		expect(model.prompts).toHaveLength(2);
		expect(await env.MY_DURABLE_OBJECT.getByName("triage").guardChecks("chat-run-1")).not.toContainEqual(expect.objectContaining({ phase: "approval" }));

		expect(await say("confirm")).toContain("Sent the approval for run chat-run-1");
		await instance.waitForStatus("complete");
		expect(await instance.getOutput()).toMatchObject({ approval: { status: "approved", by: "chat" }, applied: { status: "applied", actionId: "rollback_last_deploy", approvedBy: "chat" } });
		// The apply step re-checked live health, as it does for an approval over HTTP.
		expect(await env.MY_DURABLE_OBJECT.getByName("triage").guardChecks("chat-run-1")).toContainEqual(expect.objectContaining({ phase: "apply", name: "permission", passed: true }));
		expect(await say("confirm")).toContain("Nothing is waiting");
	});

	it("holds a bare /reject on the stored turn, keeps other slash messages from the model, and signs a confirm with the operator's name", async () => {
		await using instance = await introspectWorkflowInstance(env.REMEDIATION_WORKFLOW, "chat-run-2");
		await instance.modify(async (m) => {
			await m.disableRetryDelays();
			await m.disableSleeps();
			await m.mockStepResult({ name: "llama-diagnose" }, rollback);
		});
		await env.REMEDIATION_WORKFLOW.create({ id: "chat-run-2", params: {} });
		await instance.waitForStepResult({ name: "decide-approval" });

		const model = fakeModel(() => "unused");
		const say = async (body: unknown) => {
			const res = await ask(model, body);
			expect(res.status).toBe(200);
			return (await res.json()) as ChatResponse;
		};

		expect((await say({ message: "/deploy now" })).reply).toContain('"/approve [run id]"');
		const held = await say({ message: "/reject" });
		expect(held.messages[1].held).toEqual({ runId: "chat-run-2", approved: false });
		expect((await history()).at(-1)?.held).toEqual({ runId: "chat-run-2", approved: false });

		const sent = await say({ message: "confirm", approver: "oncall-ada" });
		expect(sent.reply).toContain("Sent the rejection for run chat-run-2");
		expect(sent).toMatchObject({ sent: true });
		expect(await say({ message: "confirm", approver: "oncall-ada" })).toMatchObject({ sent: false });
		expect(sent.messages[1].held).toBeNull();
		await instance.waitForStatus("complete");
		expect(await instance.getOutput()).toMatchObject({ approval: { status: "rejected", by: "oncall-ada" } });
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
