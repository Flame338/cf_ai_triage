import { SELF, env, introspectWorkflowInstance } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import type { RemediationResult } from "../../src/index";
import type { Telemetry } from "../../src/core/diagnosis";
import { FAILURE_TYPES } from "../../src/core/seed";

const BASE = "https://triage.test";

function post(path: string, body?: unknown): Promise<Response> {
	return SELF.fetch(`${BASE}${path}`, { method: "POST", body: body === undefined ? undefined : JSON.stringify(body) });
}

/** Runs one instance to completion with llama-diagnose failing every attempt, so no Workers AI call is made. */
async function runWithoutModel(id: string): Promise<{ output: RemediationResult; telemetry: Telemetry }> {
	await using instance = await introspectWorkflowInstance(env.REMEDIATION_WORKFLOW, id);
	await instance.modify(async (m) => {
		await m.disableRetryDelays();
		await m.disableSleeps();
		await m.mockStepError({ name: "llama-diagnose" }, new Error("Workers AI unavailable"));
	});
	await env.REMEDIATION_WORKFLOW.create({ id, params: {} });
	await instance.waitForStatus("complete");
	const telemetry = (await instance.waitForStepResult({ name: "collect-telemetry" })) as Telemetry;
	return { output: (await instance.getOutput()) as RemediationResult, telemetry };
}

describe("RemediationWorkflow steps 1 to 3", () => {
	beforeEach(async () => {
		expect((await post("/api/reset")).status).toBe(200);
		expect((await SELF.fetch(`${BASE}/api/known-errors`, { method: "DELETE" })).status).toBe(200);
	});

	it("stops after collect-telemetry when the system is healthy", async () => {
		const { output } = await runWithoutModel("healthy-1");
		expect(output).toMatchObject({ status: "no_incident", health: { status: "HEALTHY" } });
	});

	it.each(FAILURE_TYPES)("collects the %s burst, finds matching runbooks first, and asks a human when the model is down", async (failureType) => {
		expect((await post(`/api/chaos/${failureType}`)).status).toBe(200);
		const { output, telemetry } = await runWithoutModel(`degraded-${failureType}`);

		expect(telemetry.health).toMatchObject({ status: "DEGRADED", failureType });
		expect(telemetry.lineCount).toBe(30);
		expect(telemetry.samples.length).toBeGreaterThan(0);

		if (output.status !== "diagnosed") throw new Error(`expected a diagnosis, got ${output.status}`);
		const { proposal } = output;
		if (proposal.source !== "llama") throw new Error(`expected the slow path, got ${proposal.source}`);
		expect(proposal.query.length).toBeGreaterThan(0);
		expect(proposal.evidence.length).toBeGreaterThan(0);
		const top = await env.MY_DURABLE_OBJECT.getByName("triage").search(proposal.query, 1, "runbook");
		expect(top[0].failure_type).toBe(failureType);
		expect(proposal.evidence[0]).toBe(top[0].id);
		expect(proposal.outcome).toMatchObject({ status: "needs_human", actionId: null });
		expect(output.verification).toBeNull();
	});

	it("starts an instance over HTTP and reports its status", async () => {
		const res = await post("/api/remediations");
		expect(res.status).toBe(202);
		const { id } = (await res.json()) as { id: string };
		expect(typeof id).toBe("string");
		expect((await post("/api/remediations", { scenario: "explodes" })).status).toBe(400);
		expect((await SELF.fetch(`${BASE}/api/remediations`, { method: "POST", body: "{" })).status).toBe(400);
		// An empty POST reaches a deployed Worker with a non-null, zero-length body.
		const empty = await SELF.fetch(`${BASE}/api/remediations`, { method: "POST", body: "" });
		expect(empty.status).toBe(202);
		expect(((await empty.json()) as { params: unknown }).params).toEqual({ scenario: "heals" });

		const status = await SELF.fetch(`${BASE}/api/remediations/${id}`);
		expect(status.status).toBe(200);
		expect(((await status.json()) as { id: string }).id).toBe(id);

		expect((await SELF.fetch(`${BASE}/api/remediations/no-such-instance`)).status).toBe(404);
		expect((await SELF.fetch(`${BASE}/api/remediations`, { method: "PUT" })).status).toBe(405);
	});
});
