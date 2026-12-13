import { SELF, env, introspectWorkflowInstance } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import type { ProposalView } from "../../src/core/console";
import type { ActionId } from "../../src/core/actions";
import type { RemediationResult } from "../../src/index";
import { DISRUPTION_BUDGET } from "../../src/core/policy";
import type { DiagnoseOutcome } from "../../src/core/diagnosis";
import type { FailureType } from "../../src/core/seed";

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

/** What a scripted model proposal looks like to the console, for calling decideApproval directly. */
function viewOf(actionId: ActionId): ProposalView {
	return { source: "llama", query: "", evidence: [], outcome: { status: "proposed", actionId, summary: "Users see errors.", rootCause: "A test fault.", rationale: "Scripted for the test.", confidence: 0.99, attempts: 1 } };
}

type Answer = { approved: boolean; by: string } | "timeout" | "none";

/** Everything a run may change, so a run that changes nothing can be compared before and after. */
async function snapshot() {
	const { health, docCount, byKind, logs } = await triage().state();
	return { health, docCount, byKind, logCount: logs.length, knownErrors: await triage().knownErrors() };
}

/** Injects a failure, runs one instance with a scripted diagnosis, and answers the approval step as told. */
async function run(id: string, failureType: FailureType, actionId: ActionId, answer: Answer) {
	expect((await post(`/api/chaos/${failureType}`)).status).toBe(200);
	const before = await snapshot();
	await using instance = await introspectWorkflowInstance(env.REMEDIATION_WORKFLOW, id);
	await instance.modify(async (m) => {
		await m.disableRetryDelays();
		await m.disableSleeps();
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
		await triage().forgetKnownErrors();
	});

	it("applies a reversible component action on its own and writes every check", async () => {
		const out = await run("auto-1", "upstream_502_cascade", "enable_circuit_breaker", "none");
		expect(out.decision.verdict).toBe("auto");
		expect(out.approval).toEqual({ status: "not_needed" });
		expect(out.applied).toMatchObject({ status: "applied", actionId: "enable_circuit_breaker", approvedBy: "policy", replayed: false });
		expect(out.verification).toMatchObject({ verdict: "verified" });
		expect((await triage().state()).health.status).toBe("HEALTHY");

		const checks = await guardChecks("auto-1");
		expect(checks.filter((c) => c.phase === "decide").map((c) => c.name)).toEqual(["outcome_proposed", "failure_type_match", "disruption_budget", "reversible", "scope", "kill_switch"]);
		expect(checks.filter((c) => c.phase === "apply").map((c) => c.name)).toContain("permission");
		// The KEDB was empty, so the lookup missed; a miss is not a failed check, so every row passed.
		expect(checks.every((c) => c.passed && c.detail.length > 0)).toBe(true);
		expect(checks).toContainEqual(expect.objectContaining({ phase: "kedb", name: "kedb_match", passed: true, detail: expect.stringMatching(/^miss: /) }));
	});

	it("waits for a human before an irreversible action and applies once approved", async () => {
		const out = await run("approve-1", "db_pool_exhaustion", "terminate_idle_transactions", { approved: true, by: "oncall" });
		expect(out.decision.verdict).toBe("require_approval");
		expect(out.approval).toEqual({ status: "approved", by: "oncall" });
		expect(out.applied).toMatchObject({ status: "applied", approvedBy: "oncall" });
		const checks = await guardChecks("approve-1");
		expect(checks).toContainEqual(expect.objectContaining({ phase: "approval", name: "human_approval", passed: true }));
		// The approval gate shows these details to the operator, so they carry no policy syntax.
		expect(checks.filter((c) => c.phase === "decide").map((c) => c.detail)).not.toContainEqual(expect.stringContaining("on fail"));
	});

	it("takes no action when the approval times out", async () => {
		const out = await run("timeout-1", "upstream_502_cascade", "rollback_last_deploy", "timeout");
		expect(out.decision.verdict).toBe("require_approval");
		expect(out.approval).toEqual({ status: "timed_out" });
		expect(out.applied).toBeNull();
		expect(await snapshot()).toEqual(out.before);
		expect((await triage().state()).health.status).toBe("DEGRADED");
		expect(await guardChecks("timeout-1")).toContainEqual(expect.objectContaining({ phase: "approval", name: "human_approval", passed: false }));
	});

	it("takes no action when a human rejects it", async () => {
		const out = await run("reject-1", "oom_memory_leak", "rollback_last_deploy", { approved: false, by: "oncall" });
		expect(out.approval).toEqual({ status: "rejected", by: "oncall" });
		expect(out.applied).toBeNull();
		expect(await snapshot()).toEqual(out.before);
		expect((await triage().state()).health.status).toBe("DEGRADED");
	});

	it("denies an action for another failure without asking anyone", async () => {
		const out = await run("deny-1", "db_pool_exhaustion", "cap_retries", "none");
		expect(out.decision.verdict).toBe("deny");
		expect(out.applied).toBeNull();
		expect(await guardChecks("deny-1")).toContainEqual(expect.objectContaining({ phase: "decide", name: "failure_type_match", passed: false }));
	});

	it("the kill switch holds even a low-risk action for a human", async () => {
		expect(await (await post("/api/kill-switch", { enabled: true })).json()).toEqual({ enabled: true });
		const out = await run("kill-1", "upstream_502_cascade", "enable_circuit_breaker", "timeout");
		expect(out.decision.verdict).toBe("require_approval");
		expect(out.decision.reason).toContain("kill switch");
		expect(out.applied).toBeNull();
	});

	it("accepts an approval over HTTP and rejects a malformed one", async () => {
		expect((await post("/api/remediations/no-such-run/approval", { approved: true, by: "oncall" })).status).toBe(404);
		expect((await post("/api/kill-switch", { enabled: "yes" })).status).toBe(400);

		expect((await post("/api/chaos/oom_memory_leak")).status).toBe(200);
		await using instance = await introspectWorkflowInstance(env.REMEDIATION_WORKFLOW, "http-1");
		await instance.modify(async (m) => {
			await m.disableRetryDelays();
			await m.disableSleeps();
			await m.mockStepResult({ name: "llama-diagnose" }, proposal("rollback_last_deploy"));
		});
		await env.REMEDIATION_WORKFLOW.create({ id: "http-1", params: {} });
		await instance.waitForStepResult({ name: "decide-approval" });

		expect((await post("/api/remediations/http-1/approval", { approved: true })).status).toBe(400);
		expect((await post("/api/remediations/http-1/approval", { approved: true, by: "oncall" })).status).toBe(202);
		await instance.waitForStatus("complete");
		expect(await instance.getOutput()).toMatchObject({ approval: { status: "approved", by: "oncall" }, applied: { status: "applied" } });

		const status = await SELF.fetch(`${BASE}/api/remediations/http-1`);
		const { guardChecks: checks } = (await status.json()) as { guardChecks: { phase: string; name: string; passed: boolean }[] };
		expect(new Set(checks.map((c) => c.phase))).toEqual(new Set(["kedb", "decide", "approval", "apply", "verify"]));
	});
});

describe("apply step guards", () => {
	beforeEach(async () => {
		expect((await post("/api/kill-switch", { enabled: false })).status).toBe(200);
		expect((await post("/api/reset")).status).toBe(200);
		await triage().forgetKnownErrors();
	});

	it("re-checks live health at apply time and skips when the incident is gone", async () => {
		expect((await post("/api/chaos/db_pool_exhaustion")).status).toBe(200);
		const stub = triage();
		expect((await stub.decideApproval("toctou-1", viewOf("terminate_idle_transactions"))).verdict).toBe("require_approval");
		expect((await post("/api/reset")).status).toBe(200);

		const result = await stub.applyRemediation("toctou-1", "terminate_idle_transactions", { kind: "human", by: "oncall" });
		expect(result).toMatchObject({ status: "skipped" });
		expect((await stub.state()).health.status).toBe("HEALTHY");
		expect(await stub.guardChecks("toctou-1")).toContainEqual(expect.objectContaining({ phase: "apply", name: "failure_type_match", passed: false }));
	});

	it("skips an auto decision once the kill switch is turned on before apply", async () => {
		expect((await post("/api/chaos/upstream_502_cascade")).status).toBe(200);
		const stub = triage();
		expect((await stub.decideApproval("toctou-2", viewOf("cap_retries"))).verdict).toBe("auto");
		await stub.setKillSwitch(true);
		expect(await stub.applyRemediation("toctou-2", "cap_retries", { kind: "policy" })).toMatchObject({ status: "skipped" });
		expect((await stub.state()).health.status).toBe("DEGRADED");
	});

	it("applies at most once per run", async () => {
		expect((await post("/api/chaos/upstream_502_cascade")).status).toBe(200);
		const stub = triage();
		const first = await stub.applyRemediation("idem-1", "cap_retries", { kind: "policy" });
		const second = await stub.applyRemediation("idem-1", "cap_retries", { kind: "policy" });
		expect(first).toMatchObject({ status: "applied", replayed: false });
		expect(second).toEqual({ ...first, replayed: true });
	});

	it("denies further actions once the incident's disruption budget is spent", async () => {
		expect((await post("/api/chaos/upstream_502_cascade")).status).toBe(200);
		const stub = triage();
		for (let i = 0; i < DISRUPTION_BUDGET; i++) {
			expect(await stub.applyRemediation(`budget-${i}`, "cap_retries", { kind: "policy" })).toMatchObject({ status: "applied" });
		}
		const decision = await stub.decideApproval("budget-over", viewOf("enable_circuit_breaker"));
		expect(decision.verdict).toBe("deny");
		expect(decision.reason).toContain("budget is spent");

		// A new incident gets a fresh budget.
		expect((await post("/api/reset")).status).toBe(200);
		expect((await post("/api/chaos/upstream_502_cascade")).status).toBe(200);
		expect((await stub.decideApproval("budget-new", viewOf("enable_circuit_breaker"))).verdict).toBe("auto");
	});
});
