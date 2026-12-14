import { env, introspectWorkflowInstance } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { AI_BUDGET_EXHAUSTED, AI_BUDGET_NAME, AI_CALL_NEURONS } from "../../src/core/budget";
import { createHandler, type RemediationResult } from "../../src/index";
import { createRun, signed, visit } from "./session";

const BASE = "https://triage.test";

function budget() {
	return env.AI_BUDGET.getByName(AI_BUDGET_NAME);
}

describe("global Workers AI budget", () => {
	it("charges each call and sheds AI routes with 503 once the day's cap is spent, leaving the rest up", async () => {
		const calls: unknown[] = [];
		const handler = createHandler(() => async (messages) => (calls.push(messages), "All quiet."));
		const ask = async () => handler.fetch(await signed(`${BASE}/api/chat`, { method: "POST", body: JSON.stringify({ message: "what is wrong?" }) }), env);

		expect((await ask()).status).toBe(200);
		const { used, cap } = await budget().take(0);
		expect(used).toBe(AI_CALL_NEURONS);

		expect((await budget().take(cap - used)).ok).toBe(true);
		expect((await budget().take(1)).ok).toBe(false);

		const shed = await ask();
		expect(shed.status).toBe(503);
		expect(Number(shed.headers.get("Retry-After"))).toBeGreaterThan(0);
		expect(((await shed.json()) as { error: string }).error).toBe(AI_BUDGET_EXHAUSTED);
		expect(calls).toHaveLength(1);

		const stream = await handler.fetch(await signed(`${BASE}/api/chat/stream`, { method: "POST", body: JSON.stringify({ messages: [{ role: "user", parts: [{ type: "text", text: "and now?" }] }] }) }), env);
		expect(stream.status).toBe(503);

		// Commands, reads and writes never touch the model.
		const command = await handler.fetch(await signed(`${BASE}/api/chat`, { method: "POST", body: JSON.stringify({ message: "confirm" }) }), env);
		expect(command.status).toBe(200);
		expect((await visit(`${BASE}/api/state`)).status).toBe(200);
		expect((await visit(`${BASE}/api/chaos/oom_memory_leak`, { method: "POST" })).status).toBe(200);

		// A slow-path run falls back to a human instead of calling Workers AI.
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
