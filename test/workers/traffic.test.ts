import { env, introspectWorkflow } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import type { AutoTriageView, ConsoleState } from "../../src/core/console";
import type { TrafficTick } from "../../src/core/slo";
import type { RemediationResult } from "../../src/index";
import { sandbox, sessionId, visit } from "./session";

const BASE = "https://triage.test";
const SID = sessionId("00000000-0000-4000-8000-0000000000e1");
const post = (path: string, body?: unknown) => visit(`${BASE}${path}`, { method: "POST", body: body === undefined ? undefined : JSON.stringify(body) }, SID);

async function tick(): Promise<TrafficTick> {
	const res = await post("/api/traffic");
	expect(res.status).toBe(200);
	return (await res.json()) as TrafficTick;
}

async function autoTriage(enabled: boolean): Promise<AutoTriageView> {
	const res = await post("/api/auto-triage", { enabled });
	expect(res.status).toBe(200);
	return (await res.json()) as AutoTriageView;
}

describe("live traffic and SLO burn-rate auto-triage", () => {
	beforeEach(async () => {
		expect((await post("/api/kill-switch", { enabled: false })).status).toBe(200);
		await autoTriage(false);
		expect((await post("/api/reset")).status).toBe(200);
	});

	it("validates the toggle and keeps it in the console state", async () => {
		expect((await post("/api/auto-triage", { enabled: "yes" })).status).toBe(400);
		expect((await visit(`${BASE}/api/auto-triage`, { method: "DELETE" }, SID)).status).toBe(405);
		expect((await visit(`${BASE}/api/traffic`, undefined, SID)).status).toBe(405);
		expect(await autoTriage(true)).toMatchObject({ enabled: true });
		expect(((await (await visit(`${BASE}/api/state`, undefined, SID)).json()) as ConsoleState).autoTriage.enabled).toBe(true);
	});

	it("probes the public capability route and stays within SLO while healthy", async () => {
		await autoTriage(true);
		const first = await tick();
		expect(first.probe).toMatchObject({ status: 200, verdict: "good", requestId: expect.any(String) });
		expect(first.slo.firing).toBe(false);
		expect(first.autoTriage).toEqual({ started: false, reason: "not_firing" });
		const recorded = await env.TARGET.recentRequests(SID, first.probe.atMs);
		expect(recorded.find((r) => r.requestId === first.probe.requestId)).toMatchObject({ source: "public", status: 200 });
	});

	it("pages but starts nothing while auto-triage is off", async () => {
		expect((await post("/api/chaos/bad_config_deploy")).status).toBe(200);
		const burning = await tick();
		expect(burning.probe).toMatchObject({ status: 500, verdict: "error" });
		expect(burning.slo.firing).toBe(true);
		expect(burning.autoTriage).toEqual({ started: false, reason: "disabled" });
	});

	it("counts a silent 200 OK pricing bug against the SLO", async () => {
		expect((await post("/api/chaos/silent_pricing_bug")).status).toBe(200);
		const burning = await tick();
		expect(burning.probe).toMatchObject({ status: 200, verdict: "bad_payload" });
		expect(burning.slo.firing).toBe(true);
	});

	it("closes the loop: a break burns the budget, auto-triage starts one run, the fix lands and traffic returns to 200", async () => {
		await using workflows = await introspectWorkflow(env.REMEDIATION_WORKFLOW);
		await workflows.modifyAll(async (m) => {
			await m.disableRetryDelays();
			await m.disableSleeps();
			await m.mockStepResult(
				{ name: "llama-diagnose" },
				{ status: "proposed", diagnosis: { actionId: "rollback_config", confidence: 0.9, summary: "Checkout answers 500.", rootCause: "Config v2 stores the discount as a string.", rationale: "The errors began with the config push." }, attempts: 1, neurons: 0 },
			);
		});
		await autoTriage(true);
		expect((await tick()).probe.verdict).toBe("good");

		expect((await post("/api/chaos/bad_config_deploy")).status).toBe(200);
		const paged = await tick();
		expect(paged.slo.firing).toBe(true);
		if (!paged.autoTriage.started) throw new Error(`auto-triage did not start: ${paged.autoTriage.reason}`);
		const runId = paged.autoTriage.runId;

		const again = await tick();
		expect(again.autoTriage).toMatchObject({ started: false });
		expect((await sandbox(SID).state()).autoTriage.lastRun).toMatchObject({ runId });
		expect(await sandbox(SID).runStartedAt(runId)).toEqual(expect.any(Number));

		const [instance] = await workflows.get();
		await instance.waitForStatus("complete");
		const output = (await instance.getOutput()) as RemediationResult;
		expect(output).toMatchObject({ status: "diagnosed" });

		expect((await sandbox(SID).state()).health.status).toBe("HEALTHY");
		const recovered = await tick();
		expect(recovered.probe).toMatchObject({ status: 200, verdict: "good" });
		expect(recovered.autoTriage).toMatchObject({ started: false });
		expect(await workflows.get()).toHaveLength(1);
	});
});
