import { SELF, env, introspectWorkflowInstance } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import type { ActionId } from "../src/actions";
import type { RemediationResult } from "../src/index";
import type { DiagnoseOutcome } from "../src/remediation";
import type { FailureType } from "../src/seed";

const BASE = "https://triage.test";

function post(path: string, body?: unknown): Promise<Response> {
	return SELF.fetch(`${BASE}${path}`, { method: "POST", body: body === undefined ? undefined : JSON.stringify(body) });
}

function triage() {
	return env.MY_DURABLE_OBJECT.getByName("triage");
}

function proposal(actionId: ActionId): DiagnoseOutcome {
	return {
		status: "proposed",
		diagnosis: { actionId, confidence: 0.99, summary: "Users see errors.", rootCause: "A test fault.", rationale: "Scripted for the test." },
		attempts: 1,
	};
}

const NOTES = { summary: "Users see errors.", rootCause: "A test fault." };

/** Everything heal-and-learn may change, so a run that ends with "no change made" can be compared before and after. */
async function snapshot() {
	const stub = triage();
	const { health, docCount, byKind, logs } = await stub.state();
	return { health, docCount, byKind, logCount: logs.length, knownErrors: await stub.knownErrors() };
}

type Answer = { approved: boolean; by: string } | "timeout" | "none";

/** Injects a failure, runs one instance with a scripted diagnosis, and answers the approval step as told. */
async function run(id: string, failureType: FailureType, actionId: ActionId, answer: Answer) {
	expect((await post(`/api/chaos/${failureType}`)).status).toBe(200);
	const before = await snapshot();
	await using instance = await introspectWorkflowInstance(env.REMEDIATION_WORKFLOW, id);
	await instance.modify(async (m) => {
		await m.disableRetryDelays();
		await m.mockStepResult({ name: "llama-diagnose" }, proposal(actionId));
		if (answer === "timeout") await m.forceEventTimeout({ name: "await-approval" });
		else if (answer !== "none") await m.mockEvent({ type: "approval", payload: answer });
	});
	await env.REMEDIATION_WORKFLOW.create({ id, params: {} });
	await instance.waitForStatus("complete");
	const output = (await instance.getOutput()) as RemediationResult;
	if (output.status !== "diagnosed") throw new Error(`expected a diagnosis, got ${output.status}`);
	return { ...output, before };
}

/** Read from the Durable Object: once the introspector is disposed, the instance is gone, so /api/remediations/:id is 404. */
function guardChecks(id: string) {
	return triage().guardChecks(id);
}

describe("approval policy in RemediationWorkflow", () => {
	beforeEach(async () => {
		expect((await post("/api/kill-switch", { enabled: false })).status).toBe(200);
		expect((await post("/api/reset")).status).toBe(200);
	});

	it("heals a reversible component action on its own and writes every check", async () => {
		const out = await run("auto-1", "upstream_502_cascade", "enable_circuit_breaker", "none");
		expect(out.decision.verdict).toBe("auto");
		expect(out.approval).toEqual({ status: "not_needed" });
		expect(out.resolution).toMatchObject({ status: "healed", actionId: "enable_circuit_breaker", approvedBy: "policy", replayed: false });
		expect((await triage().state()).health).toMatchObject({ status: "HEALTHY", failureType: null });

		const checks = await guardChecks("auto-1");
		expect(checks.filter((c) => c.phase === "decide").map((c) => c.name)).toEqual(["outcome_proposed", "failure_type_match", "disruption_budget", "reversible", "scope", "kill_switch"]);
		expect(checks.filter((c) => c.phase === "apply").map((c) => c.name)).toContain("permission");
		expect(checks.every((c) => c.passed && c.detail.length > 0)).toBe(true);
	});

	it("approve heals the service and adds one postmortem and one known error", async () => {
		const out = await run("approve-1", "db_pool_exhaustion", "terminate_idle_transactions", { approved: true, by: "oncall" });
		expect(out.decision.verdict).toBe("require_approval");
		expect(out.approval).toEqual({ status: "approved", by: "oncall" });
		if (out.resolution.status !== "healed") throw new Error(`expected healed, got ${out.resolution.status}`);
		const { postmortemId, signature, timeToResolveMs, incidentId } = out.resolution;
		expect(out.resolution.approvedBy).toBe("oncall");
		expect(timeToResolveMs).toBeGreaterThanOrEqual(0);

		const after = await snapshot();
		expect(after.health.status).toBe("HEALTHY");
		expect(after.byKind.postmortem).toBe(out.before.byKind.postmortem + 1);
		expect(after.docCount).toBe(out.before.docCount + 1);
		expect(after.knownErrors).toHaveLength(out.before.knownErrors.length + 1);
		expect(after.knownErrors.at(-1)).toMatchObject({ runId: "approve-1", signature, failureType: "db_pool_exhaustion", actionId: "terminate_idle_transactions", postmortemId, timeToResolveMs });
		expect(after.knownErrors.at(-1)?.templates.length).toBeGreaterThan(0);
		expect(incidentId).toMatch(/^inc-/);

		const hits = await triage().search("generated remediation run reviewed", 5, "postmortem");
		expect(hits.map((h) => h.id)).toContain(postmortemId);
		expect(await guardChecks("approve-1")).toContainEqual(expect.objectContaining({ phase: "approval", name: "human_approval", passed: true }));
	});

	it("timeout ends with no change made and leaves the service and corpus untouched", async () => {
		const out = await run("timeout-1", "upstream_502_cascade", "rollback_last_deploy", "timeout");
		expect(out.decision.verdict).toBe("require_approval");
		expect(out.approval).toEqual({ status: "timed_out" });
		expect(out.resolution).toEqual({ status: "no_change", message: "no change made", reason: "approval timed_out" });
		expect(await snapshot()).toEqual(out.before);
		expect(await guardChecks("timeout-1")).toContainEqual(expect.objectContaining({ phase: "approval", name: "human_approval", passed: false }));
	});

	it("reject ends with no change made and leaves the service and corpus untouched", async () => {
		const out = await run("reject-1", "oom_memory_leak", "rollback_last_deploy", { approved: false, by: "oncall" });
		expect(out.approval).toEqual({ status: "rejected", by: "oncall" });
		expect(out.resolution).toMatchObject({ status: "no_change", message: "no change made" });
		expect(await snapshot()).toEqual(out.before);
	});

	it("denies an action for another failure without asking anyone", async () => {
		const out = await run("deny-1", "db_pool_exhaustion", "cap_retries", "none");
		expect(out.decision.verdict).toBe("deny");
		expect(out.resolution).toMatchObject({ status: "no_change", message: "no change made" });
		expect(await snapshot()).toEqual(out.before);
		expect(await guardChecks("deny-1")).toContainEqual(expect.objectContaining({ phase: "decide", name: "failure_type_match", passed: false }));
	});

	it("the kill switch holds even a low-risk action for a human", async () => {
		expect(await (await post("/api/kill-switch", { enabled: true })).json()).toEqual({ enabled: true });
		const out = await run("kill-1", "upstream_502_cascade", "enable_circuit_breaker", "timeout");
		expect(out.decision.verdict).toBe("require_approval");
		expect(out.decision.reason).toContain("kill switch");
		expect(out.resolution).toMatchObject({ status: "no_change" });
	});

	it("accepts an approval over HTTP and rejects a malformed one", async () => {
		expect((await post("/api/remediations/no-such-run/approval", { approved: true, by: "oncall" })).status).toBe(404);
		expect((await post("/api/kill-switch", { enabled: "yes" })).status).toBe(400);

		expect((await post("/api/chaos/oom_memory_leak")).status).toBe(200);
		await using instance = await introspectWorkflowInstance(env.REMEDIATION_WORKFLOW, "http-1");
		await instance.modify(async (m) => {
			await m.disableRetryDelays();
			await m.mockStepResult({ name: "llama-diagnose" }, proposal("rollback_last_deploy"));
		});
		await env.REMEDIATION_WORKFLOW.create({ id: "http-1", params: {} });
		await instance.waitForStepResult({ name: "decide-approval" });

		expect((await post("/api/remediations/http-1/approval", { approved: true })).status).toBe(400);
		expect((await post("/api/remediations/http-1/approval", { approved: true, by: "oncall" })).status).toBe(202);
		await instance.waitForStatus("complete");
		expect(await instance.getOutput()).toMatchObject({ approval: { status: "approved", by: "oncall" }, resolution: { status: "healed" } });

		const status = await SELF.fetch(`${BASE}/api/remediations/http-1`);
		const { guardChecks: checks } = (await status.json()) as { guardChecks: { phase: string; name: string; passed: boolean }[] };
		expect(new Set(checks.map((c) => c.phase))).toEqual(new Set(["decide", "approval", "apply"]));
	});
});

describe("heal-and-learn guards", () => {
	beforeEach(async () => {
		expect((await post("/api/kill-switch", { enabled: false })).status).toBe(200);
		expect((await post("/api/reset")).status).toBe(200);
	});

	it("re-checks live health at heal time and skips when the incident is gone", async () => {
		expect((await post("/api/chaos/db_pool_exhaustion")).status).toBe(200);
		const stub = triage();
		expect((await stub.decideApproval("toctou-1", "terminate_idle_transactions", "proposed")).verdict).toBe("require_approval");
		expect((await post("/api/reset")).status).toBe(200);

		const result = await stub.healAndLearn("toctou-1", "terminate_idle_transactions", { kind: "human", by: "oncall" }, NOTES);
		expect(result).toMatchObject({ status: "skipped" });
		expect((await stub.state()).health.status).toBe("HEALTHY");
		expect(await stub.guardChecks("toctou-1")).toContainEqual(expect.objectContaining({ phase: "apply", name: "failure_type_match", passed: false }));
	});

	it("skips an auto decision once the kill switch is turned on before heal", async () => {
		expect((await post("/api/chaos/upstream_502_cascade")).status).toBe(200);
		const stub = triage();
		expect((await stub.decideApproval("toctou-2", "cap_retries", "proposed")).verdict).toBe("auto");
		await stub.setKillSwitch(true);
		expect(await stub.healAndLearn("toctou-2", "cap_retries", { kind: "policy" }, NOTES)).toMatchObject({ status: "skipped" });
		expect((await stub.state()).health.status).toBe("DEGRADED");
	});

	it("heals and learns at most once per run", async () => {
		expect((await post("/api/chaos/upstream_502_cascade")).status).toBe(200);
		const stub = triage();
		const first = await stub.healAndLearn("idem-1", "cap_retries", { kind: "policy" }, NOTES);
		const after = await snapshot();
		const second = await stub.healAndLearn("idem-1", "cap_retries", { kind: "policy" }, NOTES);
		expect(first).toMatchObject({ status: "healed", replayed: false });
		expect(second).toEqual({ ...first, replayed: true });
		expect(await snapshot()).toEqual(after);
	});

	it("a healed incident is closed, so a later proposal for it is denied", async () => {
		expect((await post("/api/chaos/upstream_502_cascade")).status).toBe(200);
		const stub = triage();
		expect(await stub.healAndLearn("closed-1", "cap_retries", { kind: "policy" }, NOTES)).toMatchObject({ status: "healed" });
		const decision = await stub.decideApproval("closed-2", "enable_circuit_breaker", "proposed");
		expect(decision.verdict).toBe("deny");
		expect(decision.reason).toContain("HEALTHY");
	});
});
