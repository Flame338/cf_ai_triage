import { describe, expect, it } from "vitest";
import { ACTION_IDS, ACTIONS } from "../../src/core/actions";
import { decodeDiagnosis, MAX_QUERY_LENGTH } from "../../src/core/boundaries";
import { estimateNeurons } from "../../src/core/budget";
import type { Health } from "../../src/core/chaos";
import { buildDiagnosisPrompt, diagnose, DIAGNOSE_MAX_TOKENS, searchQueryFor, summarizeTelemetry, type ChatMessage, type ModelRunner } from "../../src/core/diagnosis";

const HEALTH: Health = { status: "DEGRADED", failureType: "db_pool_exhaustion", startedAtMs: 0 };
const VALID = {
	actionId: "terminate_idle_transactions",
	confidence: 0.82,
	summary: "Checkout requests time out waiting for a database connection.",
	rootCause: "Sessions left idle in transaction pin every pool slot.",
	rationale: "rb-db-pool-exhaustion matches the idle-in-transaction sessions in the logs.",
};
const PROMPT = buildDiagnosisPrompt(summarizeTelemetry(HEALTH, []), []);

function scripted(...replies: unknown[]): ModelRunner & { calls: ChatMessage[][] } {
	const calls: ChatMessage[][] = [];
	const run = async (messages: ChatMessage[]) => {
		calls.push(structuredClone(messages));
		if (calls.length > replies.length) throw new Error("model called too many times");
		return replies[calls.length - 1];
	};
	return Object.assign(run, { calls });
}

describe("llama-diagnose validation", () => {
	it("accepts a valid JSON string reply on the first attempt", async () => {
		const run = scripted(JSON.stringify(VALID));
		expect(await diagnose(run, PROMPT)).toEqual({ status: "proposed", diagnosis: VALID, attempts: 1, neurons: estimateNeurons(PROMPT, DIAGNOSE_MAX_TOKENS) });
		expect(run.calls).toHaveLength(1);
	});

	it("accepts an object reply, as JSON mode can return one", async () => {
		const outcome = await diagnose(scripted({ ...VALID, extra: "ignored" }), PROMPT);
		expect(outcome).toEqual({ status: "proposed", diagnosis: VALID, attempts: 1, neurons: estimateNeurons(PROMPT, DIAGNOSE_MAX_TOKENS) });
	});

	it("retries once with the validation error after an unknown action, then accepts the fix", async () => {
		const run = scripted({ ...VALID, actionId: "reboot_the_internet" }, VALID);
		const outcome = await diagnose(run, PROMPT);
		const expectedNeurons = estimateNeurons(run.calls[0], DIAGNOSE_MAX_TOKENS) + estimateNeurons(run.calls[1], DIAGNOSE_MAX_TOKENS);
		expect(outcome).toEqual({ status: "proposed", diagnosis: VALID, attempts: 2, neurons: expectedNeurons });
		const retry = run.calls[1];
		expect(retry).toHaveLength(PROMPT.length + 2);
		expect(retry.at(-2)).toEqual({ role: "assistant", content: JSON.stringify({ ...VALID, actionId: "reboot_the_internet" }) });
		expect(retry.at(-1)?.role).toBe("user");
		expect(retry.at(-1)?.content).toContain('actionId "reboot_the_internet" is not one of');
	});

	it("proposes no action and asks a human after two unknown actions", async () => {
		const run = scripted({ ...VALID, actionId: "reboot_the_internet" }, { ...VALID, actionId: "delete_prod" });
		const outcome = await diagnose(run, PROMPT);
		expect(outcome).toMatchObject({ status: "needs_human", actionId: null, attempts: 2 });
		expect(outcome.status === "needs_human" && outcome.errors).toEqual([
			expect.stringContaining('"reboot_the_internet"'),
			expect.stringContaining('"delete_prod"'),
		]);
		expect(run.calls).toHaveLength(2);
	});

	it("proposes no action and asks a human after broken JSON twice", async () => {
		const run = scripted('{"actionId": "cap_retries", "confidence": 0.9', "Sure! Here is the diagnosis: cap retries.");
		const outcome = await diagnose(run, PROMPT);
		expect(outcome).toMatchObject({ status: "needs_human", actionId: null, attempts: 2 });
		expect(outcome.status === "needs_human" && outcome.errors.every((e) => e.startsWith("invalid JSON"))).toBe(true);
		expect(run.calls[1].at(-1)?.content).toContain("invalid JSON");
	});

	it("recovers from broken JSON when the retry is valid", async () => {
		const run = scripted("{not json", "```json\n" + JSON.stringify(VALID) + "\n```");
		const outcome = await diagnose(run, PROMPT);
		const expectedNeurons = estimateNeurons(run.calls[0], DIAGNOSE_MAX_TOKENS) + estimateNeurons(run.calls[1], DIAGNOSE_MAX_TOKENS);
		expect(outcome).toEqual({ status: "proposed", diagnosis: VALID, attempts: 2, neurons: expectedNeurons });
	});

	it("never calls the model a third time", async () => {
		const run = scripted(null, undefined, VALID);
		expect(await diagnose(run, PROMPT)).toMatchObject({ status: "needs_human", actionId: null });
		expect(run.calls).toHaveLength(2);
	});

	it("lets runner errors propagate so the workflow step can retry them", async () => {
		await expect(diagnose(() => Promise.reject(new Error("AI unavailable")), PROMPT)).rejects.toThrow("AI unavailable");
	});

	it.each([
		["a confidence above 1", { ...VALID, confidence: 1.5 }, "confidence"],
		["a negative confidence", { ...VALID, confidence: -0.1 }, "confidence"],
		["a confidence given as a string", { ...VALID, confidence: "0.9" }, "confidence"],
		["a null confidence", { ...VALID, confidence: null }, "confidence"],
		["an empty summary", { ...VALID, summary: "" }, "summary"],
		["a blank rootCause", { ...VALID, rootCause: "   " }, "rootCause"],
		["a missing rationale", { ...VALID, rationale: undefined }, "rationale"],
		["a missing actionId", { ...VALID, actionId: undefined }, "actionId"],
		["an array", [VALID], "JSON object"],
	])("rejects %s", (_name, value, field) => {
		const res = decodeDiagnosis(value);
		expect(res.ok).toBe(false);
		expect(!res.ok && res.error).toContain(field);
	});

	it("accepts confidence at both ends of the range and trims text", () => {
		expect(decodeDiagnosis({ ...VALID, confidence: 0 }).ok).toBe(true);
		expect(decodeDiagnosis({ ...VALID, confidence: 1, summary: `  ${VALID.summary}  ` })).toEqual({ ok: true, value: { ...VALID, confidence: 1 } });
	});

	it("lists every catalog action in the prompt and the id list", () => {
		expect([...ACTION_IDS].sort()).toEqual(Object.keys(ACTIONS).sort());
		for (const id of ACTION_IDS) expect(PROMPT[0].content).toContain(id);
	});
});

describe("telemetry summary and search query", () => {
	const lines = [
		{ id: "chaos-000001-01", failureType: null, title: "orders-api WARN", createdAtMs: 0, body: "2026-12-13T00:00:00.000Z WARN orders-api: connection pool saturated, 91% of requests waited" },
		{ id: "chaos-000001-02", failureType: null, title: "cart-api INFO", createdAtMs: 0, body: "2026-12-13T00:00:03.000Z INFO cart-api: healthy" },
		{ id: "chaos-000001-03", failureType: null, title: "orders-api ERROR", createdAtMs: 0, body: "2026-12-13T00:00:06.000Z ERROR orders-api: timeout acquiring connection from pool after 5000ms" },
	];

	it("counts levels, ranks services and keeps only WARN and ERROR samples, newest first", () => {
		const t = summarizeTelemetry(HEALTH, lines);
		expect(t.levels).toEqual({ WARN: 1, INFO: 1, ERROR: 1 });
		expect(t.services).toEqual(["orders-api"]);
		expect(t.samples).toEqual(["orders-api: timeout acquiring connection from pool after 5000ms", "orders-api: connection pool saturated, 91% of requests waited"]);
	});

	it("builds a query of distinct words within the search limit", () => {
		const query = searchQueryFor(summarizeTelemetry(HEALTH, lines));
		expect(query).toBe("orders timeout acquiring connection from pool after saturated requests waited");
		const long = summarizeTelemetry(HEALTH, Array.from({ length: 12 }, (_, i) => ({ ...lines[0], body: `t WARN ${"word".repeat(i + 1)}x `.repeat(20) })));
		expect(searchQueryFor(long).length).toBeLessThanOrEqual(MAX_QUERY_LENGTH);
	});
});
