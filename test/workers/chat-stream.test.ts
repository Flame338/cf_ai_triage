import { env, introspectWorkflowInstance } from "cloudflare:test";
import { simulateReadableStream } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { visit, sandbox, createRun, signed } from "./session";
import { beforeEach, describe, expect, it } from "vitest";
import { createHandler } from "../../src/index";
import type { ChatEntry } from "../../src/core/chat";
import type { Grounding } from "../../src/core/chat-stream";
import type { DiagnoseOutcome } from "../../src/core/diagnosis";

const BASE = "https://triage.test";

/** A model that streams the given pieces as text deltas and records every call. */
function streamingModel(pieces: string[]) {
	return new MockLanguageModelV4({
		doStream: async () => ({
			stream: simulateReadableStream({
				chunks: [
					{ type: "text-start" as const, id: "t" },
					...pieces.map((delta) => ({ type: "text-delta" as const, id: "t", delta })),
					{ type: "text-end" as const, id: "t" },
					{
						type: "finish" as const,
						finishReason: { unified: "stop" as const, raw: undefined },
						usage: { inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 1, text: 1, reasoning: undefined } },
					},
				],
			}),
		}),
	});
}

function failingModel() {
	return new MockLanguageModelV4({
		doStream: async () => {
			throw new Error("model exploded");
		},
	});
}

async function ask(model: MockLanguageModelV4, body: unknown): Promise<Response> {
	const request = new Request(`${BASE}/api/chat/stream`, { method: "POST", body: JSON.stringify(body) });
	return createHandler(
		() => async () => "unused",
		() => model,
	).fetch(await signed(request), env);
}

/** The body the AI SDK chat transport sends. */
function turn(text: string, extra: Record<string, unknown> = {}) {
	return { id: "chat-1", trigger: "submit-message", messages: [{ id: "u1", role: "user", parts: [{ type: "text", text }] }], ...extra };
}

interface Chunk {
	type: string;
	[key: string]: unknown;
}

async function chunks(res: Response): Promise<Chunk[]> {
	const text = await res.text();
	return text
		.split("\n")
		.filter((line) => line.startsWith("data: ") && line !== "data: [DONE]")
		.map((line) => JSON.parse(line.slice("data: ".length)));
}

function grounding(all: Chunk[]): Grounding {
	const part = all.find((c) => c.type === "data-grounding");
	if (part === undefined) throw new Error("no data-grounding part");
	return part.data as Grounding;
}

function history(): Promise<ChatEntry[]> {
	return sandbox()
		.chatContext("history")
		.then((c) => c.history);
}

describe("POST /api/chat/stream", () => {
	beforeEach(async () => {
		expect((await visit(`${BASE}/api/reset`, { method: "POST" })).status).toBe(200);
		expect((await visit(`${BASE}/api/chaos/db_pool_exhaustion`, { method: "POST" })).status).toBe(200);
	});

	it("streams the draft, then a data-grounding part with invented ids stripped, and stores the turn", async () => {
		const model = streamingModel(["Terminate idle transactions ", "[rb-db-pool-exhaustion] ", "and restart pgbouncer [rb-invented-fix]."]);
		const res = await ask(model, turn("How do I fix the database pool exhaustion?"));
		expect(res.status).toBe(200);
		expect(res.headers.get("x-vercel-ai-ui-message-stream")).toBe("v1");
		const all = await chunks(res);

		const types = all.map((c) => c.type);
		expect(types.filter((t) => t === "text-delta")).toHaveLength(3);
		expect(types.indexOf("text-start")).toBeLessThan(types.indexOf("text-delta"));
		expect(types.indexOf("text-end")).toBeLessThan(types.indexOf("data-grounding"));
		expect(types.at(-1)).toBe("finish");
		expect(all.filter((c) => c.type === "text-delta").map((c) => c.delta).join("")).toContain("[rb-invented-fix]");

		const g = grounding(all);
		expect(g).toMatchObject({
			reply: "Terminate idle transactions [rb-db-pool-exhaustion] and restart pgbouncer.",
			citedIds: ["rb-db-pool-exhaustion"],
			droppedIds: ["rb-invented-fix"],
			held: null,
			sent: false,
		});
		expect(g.sources.map((s) => s.id)).toEqual(["rb-db-pool-exhaustion"]);

		const [user, assistant] = (await history()).slice(-2);
		expect([user.role, user.content]).toEqual(["user", "How do I fix the database pool exhaustion?"]);
		expect(assistant).toMatchObject({ id: g.entryId, role: "assistant", content: g.reply, citedIds: g.citedIds, droppedIds: g.droppedIds });

		// The prompt is the same grounded prompt /api/chat builds, with the system turn split out.
		const [call] = model.doStreamCalls;
		expect(call.temperature).toBe(0.2);
		expect(call.maxOutputTokens).toBe(256);
		expect(JSON.stringify(call.prompt)).toContain("<documents>");
	});

	it("ends with an error part and stores nothing when the model fails", async () => {
		const before = await history();
		const res = await ask(failingModel(), turn("What now?"));
		expect(res.status).toBe(200);
		const all = await chunks(res);
		expect(all.find((c) => c.type === "error")).toMatchObject({ errorText: "the assistant is unavailable; try again shortly" });
		expect(all.some((c) => c.type === "data-grounding")).toBe(false);
		expect(await history()).toEqual(before);
	});

	it("rejects bad bodies and other methods with JSON, not a stream", async () => {
		const model = streamingModel(["unused"]);
		const bad: unknown[] = [{}, { messages: "x" }, { messages: [] }, { messages: [{ role: "assistant", parts: [{ type: "text", text: "hi" }] }] }, turn("a".repeat(501)), turn("hi", { approver: 7 })];
		for (const body of bad) {
			const res = await ask(model, body);
			expect(res.status, JSON.stringify(body)).toBe(400);
			expect(await res.json()).toHaveProperty("error");
		}
		const wrong = await createHandler(() => async () => "unused", () => model).fetch(await signed(new Request(`${BASE}/api/chat/stream`)), env);
		expect(wrong.status).toBe(405);
		expect(model.doStreamCalls).toHaveLength(0);
	});
});

describe("approving a run through /api/chat/stream", () => {
	const rollback: DiagnoseOutcome = {
		status: "proposed",
		diagnosis: { actionId: "rollback_last_deploy", confidence: 0.99, summary: "Users see errors.", rootCause: "A test fault.", rationale: "Scripted for the test." },
		attempts: 1,
	};

	beforeEach(async () => {
		expect((await visit(`${BASE}/api/kill-switch`, { method: "POST", body: JSON.stringify({ enabled: false }) })).status).toBe(200);
		expect((await visit(`${BASE}/api/reset`, { method: "POST" })).status).toBe(200);
		expect((await visit(`${BASE}/api/chaos/oom_memory_leak`, { method: "POST" })).status).toBe(200);
	});

	it("holds /approve, then sends it on confirm, without calling the model", async () => {
		await using instance = await introspectWorkflowInstance(env.REMEDIATION_WORKFLOW, "stream-run-1");
		await instance.modify(async (m) => {
			await m.disableRetryDelays();
			await m.disableSleeps();
			await m.mockStepResult({ name: "llama-diagnose" }, rollback);
		});
		await createRun({ id: "stream-run-1", params: {} });
		await instance.waitForStepResult({ name: "decide-approval" });

		const model = streamingModel(["unused"]);
		const held = await chunks(await ask(model, turn("/approve")));
		const heldGrounding = grounding(held);
		expect(heldGrounding.held).toEqual({ runId: "stream-run-1", approved: true });
		expect(heldGrounding).toMatchObject({ sent: false, citedIds: [], droppedIds: [], sources: [] });
		expect(held.find((c) => c.type === "text-delta")?.delta).toBe(heldGrounding.reply);
		expect(heldGrounding.reply).toContain("stream-run-1");

		const sent = await chunks(await ask(model, turn("confirm", { approver: "oncall-ada" })));
		expect(grounding(sent)).toMatchObject({ sent: true, held: null });
		await instance.waitForStatus("complete");
		expect(await instance.getOutput()).toMatchObject({ approval: { status: "approved", by: "oncall-ada" } });
		expect(model.doStreamCalls).toHaveLength(0);

		const stored = await history();
		expect(stored.slice(-4).map((m) => m.role)).toEqual(["user", "assistant", "user", "assistant"]);
		expect(stored.at(-3)?.held).toEqual({ runId: "stream-run-1", approved: true });
	});
});
