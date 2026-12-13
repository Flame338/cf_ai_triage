import { SELF, env, introspectWorkflowInstance } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import type { ConsoleEvent, ConsoleState, RunView } from "../../src/index";
import type { DiagnoseOutcome } from "../../src/core/diagnosis";

const BASE = "https://triage.test";

function post(path: string, body?: unknown): Promise<Response> {
	return SELF.fetch(`${BASE}${path}`, { method: "POST", body: body === undefined ? undefined : JSON.stringify(body) });
}

async function get<T>(path: string): Promise<T> {
	const res = await SELF.fetch(`${BASE}${path}`);
	expect(res.status).toBe(200);
	return (await res.json()) as T;
}

const rollback: DiagnoseOutcome = {
	status: "proposed",
	diagnosis: { actionId: "rollback_last_deploy", confidence: 0.99, summary: "Users see errors.", rootCause: "A test fault.", rationale: "Scripted for the test." },
	attempts: 1,
};

/** Opens a console socket and collects every event after the snapshot. */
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

describe("console state projection", () => {
	beforeEach(async () => {
		expect((await post("/api/kill-switch", { enabled: false })).status).toBe(200);
		expect((await post("/api/reset")).status).toBe(200);
	});

	it("carries the kill switch in /api/state and announces changes to it", async () => {
		const { ws, events, waitFor } = await listen();
		expect((await get<ConsoleState>("/api/state")).killSwitch).toBe(false);

		await post("/api/kill-switch", { enabled: true });
		await waitFor((e) => e.type === "killSwitch");
		expect(events).toContainEqual({ type: "killSwitch", enabled: true });
		expect((await get<ConsoleState>("/api/state")).killSwitch).toBe(true);
		expect(await get("/api/kill-switch")).toEqual({ enabled: true });

		expect((await SELF.fetch(`${BASE}/api/known-errors`, { method: "DELETE" })).status).toBe(200);
		await waitFor((e) => e.type === "knownErrors");
		ws.close(1000, "done");
	});

	it("lets a reloaded console find a run paused for approval and answer it", async () => {
		expect((await post("/api/chaos/oom_memory_leak")).status).toBe(200);
		const { ws, waitFor } = await listen();
		await using instance = await introspectWorkflowInstance(env.REMEDIATION_WORKFLOW, "reload-1");
		await instance.modify(async (m) => {
			await m.disableRetryDelays();
			await m.disableSleeps();
			await m.mockStepResult({ name: "llama-diagnose" }, rollback);
		});
		await env.REMEDIATION_WORKFLOW.create({ id: "reload-1", params: {} });
		await instance.waitForStepResult({ name: "decide-approval" });
		await waitFor((e) => e.type === "run" && e.runId === "reload-1");

		// A fresh page load reads only these two routes.
		expect((await get<ConsoleState>("/api/state")).runIds[0]).toBe("reload-1");
		const { runs } = await get<{ runs: RunView[] }>("/api/remediations");
		const paused = runs.find((r) => r.id === "reload-1");
		expect(paused).toMatchObject({ path: "llama", awaitingApproval: true });
		expect(paused?.stages.find((s) => s.stage === "approval")?.state).toBe("active");
		// The workflow output is null while paused, so the card's diagnosis comes from the stored proposal.
		expect(paused?.output).toBeNull();
		expect(paused?.proposal).toMatchObject({
			source: "llama",
			outcome: { status: "proposed", actionId: "rollback_last_deploy", summary: "Users see errors.", rootCause: "A test fault.", rationale: "Scripted for the test.", confidence: 0.99, attempts: 1 },
		});
		expect(paused?.proposal?.source === "llama" ? paused.proposal.evidence : null).toBeInstanceOf(Array);

		expect((await post("/api/remediations/reload-1/approval", { approved: true, by: "oncall" })).status).toBe(202);
		await instance.waitForStatus("complete");
		const done = await get<RunView>("/api/remediations/reload-1");
		expect(done.awaitingApproval).toBe(false);
		expect(done.stages.map((s) => s.state)).toEqual(["done", "done", "done", "done", "done", "done", "done", "done"]);
		expect(done.guardChecks.some((c) => c.phase === "verify")).toBe(true);
		expect(done.proposal).toEqual(paused?.proposal);
		ws.close(1000, "done");
	});

	it("delivers fresh state on WebSocket reconnect after a socket closes mid-incident", async () => {
		expect((await post("/api/chaos/upstream_502_cascade")).status).toBe(200);
		const first = await listen();
		const second = await listen();
		first.ws.close(1000, "network drop");

		const autoFix: DiagnoseOutcome = {
			status: "proposed",
			diagnosis: { actionId: "cap_retries", confidence: 0.95, summary: "Upstream 502s.", rootCause: "Retry storm.", rationale: "Scripted for the test." },
			attempts: 1,
		};
		await using instance = await introspectWorkflowInstance(env.REMEDIATION_WORKFLOW, "reconnect-1");
		await instance.modify(async (m) => {
			await m.disableRetryDelays();
			await m.disableSleeps();
			await m.mockStepResult({ name: "llama-diagnose" }, autoFix);
		});
		await env.REMEDIATION_WORKFLOW.create({ id: "reconnect-1", params: {} });
		await instance.waitForStatus("complete");
		await second.waitFor((e) => e.type === "knownErrors");

		// A fresh socket after reconnect immediately receives the post-verification snapshot.
		const reconnected = await listen();
		const snapshot = reconnected.events.find((e) => e.type === "snapshot");
		expect(snapshot?.type).toBe("snapshot");
		if (snapshot?.type === "snapshot") {
			expect(snapshot.state.health.status).toBe("HEALTHY");
			expect(snapshot.state.runIds).toContain("reconnect-1");
		}
		second.ws.close(1000, "done");
		reconnected.ws.close(1000, "done");
	});
});
