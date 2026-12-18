import { env, introspectWorkflowInstance } from "cloudflare:test";
import { simulateReadableStream } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it } from "vitest";
import { AI_BUDGET_EXHAUSTED, AI_BUDGET_NAME, estimateNeurons } from "../../src/core/budget";
import { CHAT_MAX_TOKENS } from "../../src/core/chat";
import type { ChatMessage } from "../../src/core/diagnosis";
import { createHandler, type RemediationResult } from "../../src/index";
import { createRun, signed, visit } from "./session";

const BASE = "https://triage.test";

function budget() {
	return env.AI_BUDGET.getByName(AI_BUDGET_NAME);
}

function uiTurn(text: string) {
	return JSON.stringify({ id: "chat-1", trigger: "submit-message", messages: [{ id: "u1", role: "user", parts: [{ type: "text", text }] }] });
}

function asChatMessages(prompt: Parameters<MockLanguageModelV4["doStream"]>[0]["prompt"]): ChatMessage[] {
	return prompt.map((m) => ({
		role: m.role as ChatMessage["role"],
		content: typeof m.content === "string" ? m.content : m.content.map((p) => (p.type === "text" ? p.text : "")).join(""),
	}));
}

describe("global Workers AI budget", () => {
	it("charges each call and sheds AI routes with 503 once the day's cap is spent, leaving the rest up", async () => {
		const calls: ChatMessage[][] = [];
		const model = new MockLanguageModelV4({
			doStream: async ({ prompt }) => {
				calls.push(asChatMessages(prompt));
				return {
					stream: simulateReadableStream({
						chunks: [
							{ type: "text-start" as const, id: "t" },
							{ type: "text-delta" as const, id: "t", delta: "All quiet." },
							{ type: "text-end" as const, id: "t" },
							{
								type: "finish" as const,
								finishReason: { unified: "stop" as const, raw: undefined },
								usage: { inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 1, text: 1, reasoning: undefined } },
							},
						],
					}),
				};
			},
		});
		const handler = createHandler(() => model);
		const ask = async (text = "what is wrong?") => handler.fetch(await signed(`${BASE}/api/chat/stream`, { method: "POST", body: uiTurn(text) }), env);

		const first = await ask();
		expect(first.status).toBe(200);
		await first.text();
		const { used, cap } = await budget().take(0);
		expect(used).toBe(estimateNeurons(calls[0], CHAT_MAX_TOKENS));
		expect(used).toBeGreaterThan(CHAT_MAX_TOKENS * 0.2);

		expect((await budget().take(cap - used)).ok).toBe(true);
		expect((await budget().take(1)).ok).toBe(false);

		const shed = await ask();
		expect(shed.status).toBe(503);
		expect(Number(shed.headers.get("Retry-After"))).toBeGreaterThan(0);
		expect(((await shed.json()) as { error: string }).error).toBe(AI_BUDGET_EXHAUSTED);
		expect(calls).toHaveLength(1);

		const command = await ask("confirm");
		expect(command.status).toBe(200);
		await command.text();
		expect((await visit(`${BASE}/api/state`)).status).toBe(200);
		expect((await visit(`${BASE}/api/chaos/oom_memory_leak`, { method: "POST" })).status).toBe(200);

		await using instance = await introspectWorkflowInstance(env.REMEDIATION_WORKFLOW, "budget-run-1");
		await instance.modify(async (m) => {
			await m.disableRetryDelays();
			await m.disableSleeps();
		});
		await createRun({ id: "budget-run-1", params: {} });
		await instance.waitForStatus("complete");
		const output = (await instance.getOutput()) as RemediationResult;
		if (output.status !== "diagnosed" || output.proposal.source !== "llama") throw new Error("expected a slow-path diagnosis");
		expect(output.proposal.outcome).toMatchObject({ status: "needs_human", errors: [expect.stringContaining("Workers AI budget")] });
	});
});
