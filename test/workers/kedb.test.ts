import { env, introspectWorkflowInstance, runInDurableObject } from "cloudflare:test";
import { visit, sandbox, createRun, SID } from "./session";
import { beforeEach, describe, expect, it } from "vitest";
import type { ActionId } from "../../src/core/actions";
import type { PostActionScenario } from "../../src/core/chaos";
import type { RemediationResult } from "../../src/index";
import type { DiagnoseOutcome } from "../../src/core/diagnosis";
import type { FailureType } from "../../src/core/seed";
import { remediationTarget } from "../../src/remediation/target";

const BASE = "https://triage.test";
const NOTES = { summary: "Users see errors.", rootCause: "A test fault." };

function post(path: string, body?: unknown): Promise<Response> {
	return visit(`${BASE}${path}`, { method: "POST", body: body === undefined ? undefined : JSON.stringify(body) });
}

function triage() {
	return sandbox();
}

function proposal(actionId: ActionId): DiagnoseOutcome {
	return {
		status: "proposed",
		diagnosis: { actionId, confidence: 0.9, summary: "Users see errors.", rootCause: "A test fault.", rationale: "Scripted for the test." },
		attempts: 1,
		neurons: 0,
	};
}

interface RunOptions {
	/** What llama-diagnose answers if the run reaches it; "down" fails it, so a slow-path run proposes nothing. */
	diagnosis: ActionId | "down";
	fallback?: ActionId | "down";
	scenario?: PostActionScenario;
	approval?: { approved: boolean; by: string } | "timeout";
}

type Diagnosed = Extract<RemediationResult, { status: "diagnosed" }>;

/** Runs one instance to completion against the current incident, with no Workers AI call and no real sleep. */
async function run(id: string, options: RunOptions): Promise<Diagnosed> {
	await using instance = await introspectWorkflowInstance(env.REMEDIATION_WORKFLOW, id);
	await instance.modify(async (m) => {
		await m.disableRetryDelays();
		await m.disableSleeps();
		if (options.diagnosis === "down") await m.mockStepError({ name: "llama-diagnose" }, new Error("Workers AI unavailable"));
		else await m.mockStepResult({ name: "llama-diagnose" }, proposal(options.diagnosis));
		if (options.fallback === undefined || options.fallback === "down") await m.mockStepError({ name: "llama-diagnose-fallback" }, new Error("Workers AI unavailable"));
		else await m.mockStepResult({ name: "llama-diagnose-fallback" }, proposal(options.fallback));
		if (options.approval === "timeout") await m.forceEventTimeout({ name: "await-approval" });
		else if (options.approval !== undefined) await m.mockEvent({ type: "approval", payload: options.approval });
	});
	await createRun({ id, params: options.scenario === undefined ? {} : { scenario: options.scenario } });
	await instance.waitForStatus("complete");
	const output = (await instance.getOutput()) as RemediationResult;
	if (output.status !== "diagnosed") throw new Error(`expected a diagnosis, got ${output.status}`);
	return output;
}

async function chaos(failureType: FailureType): Promise<void> {
	expect((await post(`/api/chaos/${failureType}`)).status).toBe(200);
}

/** Learns a fix the slow way: one incident, diagnosed, applied, verified. */
async function learn(id: string, failureType: FailureType, actionId: ActionId): Promise<string> {
	await chaos(failureType);
	const out = await run(id, { diagnosis: actionId });
	expect(out.proposal.source).toBe("llama");
	expect(out.verification).toMatchObject({ verdict: "verified" });
	if (out.verification?.knownErrorId == null) throw new Error("expected the KEDB to keep the fix");
	return out.verification.knownErrorId;
}

async function knownError(id: string) {
	const entry = (await triage().knownErrors()).find((e) => e.id === id);
	if (entry === undefined) throw new Error(`no KEDB entry ${id}`);
	return entry;
}

function openIncidents(): Promise<number> {
	return runInDurableObject(triage(), (_, state) => state.storage.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM incidents WHERE resolved_at IS NULL").one().n);
}

describe("KEDB fast path and post-action verification", () => {
	beforeEach(async () => {
		expect((await post("/api/kill-switch", { enabled: false })).status).toBe(200);
		expect((await post("/api/reset")).status).toBe(200);
		expect(await (await visit(`${BASE}/api/known-errors`, { method: "DELETE" })).json()).toMatchObject({ deleted: expect.any(Number) });
	});

	it("learns a fix on the slow path only once it is verified, and leaves a searchable postmortem", async () => {
		await chaos("upstream_502_cascade");
		const before = await triage().state();
		const out = await run("learn-1", { diagnosis: "enable_circuit_breaker" });

		expect(out.proposal.source).toBe("llama");
		expect(out.applied).toMatchObject({ status: "applied" });
		expect(out.verification).toMatchObject({ verdict: "verified", lines: 6, failing: 0, health: { status: "HEALTHY" }, replayed: false });
		expect((await triage().state()).health.status).toBe("HEALTHY");
		expect(await openIncidents()).toBe(0);

		const entry = await knownError(out.verification?.knownErrorId ?? "");
		expect(entry).toMatchObject({ actionId: "enable_circuit_breaker", failureType: "upstream_502_cascade", status: "active", verifiedCount: 1, failedCount: 0 });
		expect(entry.templates).toEqual(out.templates);

		const after = await triage().state();
		expect(after.byKind.postmortem).toBe(before.byKind.postmortem + 1);
		expect(out.verification?.postmortemId).toBe("pm-learned-learn-1");
		const hits = await triage().search("generated remediation run reviewed", 5, "postmortem");
		expect(hits.map((h) => h.id)).toContain("pm-learned-learn-1");

		// A generated postmortem can be deleted over HTTP; the seed corpus cannot.
		const del = (id: string) => visit(`${BASE}/api/postmortems/${id}`, { method: "DELETE" });
		expect((await del("pm-001")).status).toBe(400);
		expect((await del("pm-learned-learn-1")).status).toBe(200);
		expect((await del("pm-learned-learn-1")).status).toBe(404);
		expect((await triage().state()).byKind.postmortem).toBe(before.byKind.postmortem);
		expect((await triage().search("generated remediation run reviewed", 5, "postmortem")).map((h) => h.id)).not.toContain("pm-learned-learn-1");

		const checks = await triage().guardChecks("learn-1");
		expect(checks).toContainEqual(expect.objectContaining({ phase: "kedb", name: "source", passed: true, detail: "llama" }));
		expect(checks).toContainEqual(expect.objectContaining({ phase: "verify", name: "healing_verified", passed: true, detail: "verified: HEALING -> HEALTHY; incident resolved" }));
	});

	it("takes the fast path on the next burst of the same failure, skipping search and diagnosis", async () => {
		const id = await learn("fast-learn", "upstream_502_cascade", "cap_retries");
		await chaos("upstream_502_cascade");
		const postmortems = (await triage().state()).byKind.postmortem;
		// The model is down, so a slow-path run could only ask a human; this one applies the known fix.
		const out = await run("fast-1", { diagnosis: "down" });

		expect(out.proposal).toMatchObject({ source: "kedb", match: { hit: true, knownErrorId: id, actionId: "cap_retries" } });
		expect(out.decision.verdict).toBe("auto");
		expect(out.verification).toMatchObject({ verdict: "verified", knownErrorId: id });
		expect(await knownError(id)).toMatchObject({ status: "active", verifiedCount: 2 });
		expect(out.verification?.postmortemId).toBe("pm-learned-fast-learn");
		expect((await triage().state()).byKind.postmortem).toBe(postmortems);
		expect((await triage().search("generated remediation run reviewed", 10, "postmortem")).map((h) => h.id)).not.toContain("pm-learned-fast-1");

		expect(await triage().runProposal("fast-1")).toEqual({ source: "kedb", knownErrorId: id, actionId: "cap_retries", overlap: { jaccard: 1, containment: 1 } });

		const checks = await triage().guardChecks("fast-1");
		expect(checks).toContainEqual(expect.objectContaining({ phase: "kedb", name: "source", passed: true, detail: "kedb" }));
		const match = checks.find((c) => c.phase === "kedb" && c.name === "kedb_match");
		expect(match?.detail).toMatch(new RegExp(`^${id}: jaccard \\d\\.\\d\\d, containment \\d\\.\\d\\d; proposes cap_retries$`));
		expect(new Set(checks.map((c) => c.phase))).toEqual(new Set(["kedb", "decide", "apply", "verify"]));
	});

	it("does not match another failure's entry", async () => {
		await learn("cross-learn", "upstream_502_cascade", "cap_retries");
		await chaos("oom_memory_leak");
		const out = await run("cross-1", { diagnosis: "down" });
		expect(out.proposal.source).toBe("llama");
		expect(out.applied).toBeNull();
		expect(await triage().runProposal("cross-1")).toMatchObject({
			source: "llama",
			outcome: { status: "needs_human", reason: "Workers AI did not answer", errors: ["Workers AI unavailable"], attempts: 0 },
		});
	});

	it("still holds a fast-path fix for a human when the kill switch is on", async () => {
		await learn("kill-learn", "upstream_502_cascade", "enable_circuit_breaker");
		await post("/api/kill-switch", { enabled: true });
		await chaos("upstream_502_cascade");
		const out = await run("kill-fast", { diagnosis: "down", approval: "timeout" });

		expect(out.proposal.source).toBe("kedb");
		expect(out.decision.verdict).toBe("require_approval");
		expect(out.decision.reason).toContain("kill switch");
		expect(out.approval).toEqual({ status: "timed_out" });
		expect(out.applied).toBeNull();
		expect(out.verification).toBeNull();
		expect((await triage().state()).health.status).toBe("DEGRADED");
	});

	it("still asks a human before a fast-path fix that cannot be undone", async () => {
		await chaos("db_pool_exhaustion");
		const learned = await run("irrev-learn", { diagnosis: "terminate_idle_transactions", approval: { approved: true, by: "oncall" } });
		expect(learned.verification).toMatchObject({ verdict: "verified" });

		await chaos("db_pool_exhaustion");
		const out = await run("irrev-fast", { diagnosis: "down", approval: { approved: false, by: "oncall" } });
		expect(out.proposal.source).toBe("kedb");
		expect(out.decision.verdict).toBe("require_approval");
		expect(out.applied).toBeNull();
	});

	it("demotes a fast-path entry whose fix fails verification and never marks the system HEALTHY", async () => {
		const id = await learn("fail-learn", "oom_memory_leak", "scale_out_lower_concurrency");
		await chaos("oom_memory_leak");
		const out = await run("fail-fast", { diagnosis: "down", scenario: "persists" });

		expect(out.proposal.source).toBe("kedb");
		expect(out.applied).toMatchObject({ status: "applied" });
		expect(out.verification).toMatchObject({ verdict: "failed", lines: 6, failing: 6, knownErrorId: id, postmortemId: null, health: { status: "DEGRADED" } });
		expect((await triage().state()).health).toMatchObject({ status: "DEGRADED", failureType: "oom_memory_leak" });
		expect(await openIncidents()).toBe(1);
		expect(await knownError(id)).toMatchObject({ status: "demoted", verifiedCount: 1, failedCount: 1 });
		expect(await triage().guardChecks("fail-fast")).toContainEqual(expect.objectContaining({ phase: "verify", name: "kedb_update", passed: false, detail: `demoted ${id}: its fix did not heal the system` }));

		expect(out.fallback?.plan).toMatchObject({ kind: "fallback", compensate: true });
		expect(out.fallback?.compensation).toMatchObject({ status: "performed" });
		expect(out.fallback?.attempt?.decision.verdict).toBe("deny");
		expect(out.fallback?.attempt?.applied).toBeNull();
		expect(await triage().guardChecks("fail-fast")).toContainEqual(expect.objectContaining({ phase: "fallback", name: "escalated_to_human", passed: false }));

		const next = await run("fail-next", { diagnosis: "down" });
		expect(next.proposal).toMatchObject({ source: "llama" });
		expect(next.proposal.source === "llama" && next.proposal.outcome.status).toBe("needs_human");
	});

	it("falls back once, then fails again and leaves the incident to a human", async () => {
		const id = await learn("twice-learn", "upstream_502_cascade", "cap_retries");
		await chaos("upstream_502_cascade");
		const out = await run("twice", { diagnosis: "down", fallback: "enable_circuit_breaker", scenario: "persists" });
		expect(out.verification).toMatchObject({ verdict: "failed", knownErrorId: id });
		expect(out.fallback?.attempt?.applied).toMatchObject({ status: "applied", actionId: "enable_circuit_breaker" });
		expect(out.fallback?.attempt?.verification).toMatchObject({ verdict: "failed", knownErrorId: null, health: { status: "DEGRADED" } });
		expect(await triage().knownErrors()).toEqual([expect.objectContaining({ id, status: "demoted" })]);
		const checks = await triage().guardChecks("twice");
		expect(checks.filter((c) => c.phase.startsWith("fallback:verify")).map((c) => c.name)).toEqual(["post_action_telemetry", "healing_verified", "kedb_update", "escalated_to_human"]);
	});

	it("escalates without a second fix when the disruption budget is spent", async () => {
		const id = await learn("budget-learn", "oom_memory_leak", "scale_out_lower_concurrency");
		await chaos("oom_memory_leak");
		expect(await triage().applyRemediation("budget-earlier", "scale_out_lower_concurrency", { kind: "policy" })).toMatchObject({ status: "applied" });
		const out = await run("budget-fast", { diagnosis: "down", fallback: "scale_out_lower_concurrency", scenario: "persists" });
		expect(out.verification).toMatchObject({ verdict: "failed", knownErrorId: id });
		expect(out.fallback).toMatchObject({ plan: { kind: "escalate" }, compensation: null, attempt: null });
		expect(await triage().guardChecks("budget-fast")).toContainEqual(
			expect.objectContaining({ phase: "fallback", name: "slow_path_fallback", passed: false, detail: "no second attempt: 2 of 2 remediations already applied to this incident; a human must take over" }),
		);
	});

	it("does not keep a slow-path fix that fails verification", async () => {
		await chaos("upstream_502_cascade");
		const out = await run("fail-slow", { diagnosis: "enable_circuit_breaker", scenario: "persists" });
		expect(out.verification).toMatchObject({ verdict: "failed", knownErrorId: null });
		expect((await triage().state()).health.status).toBe("DEGRADED");
		expect(await triage().knownErrors()).toEqual([]);
	});

	it("escalates to a human and leaves the KEDB alone when nothing is logged after the fix", async () => {
		const id = await learn("silent-learn", "upstream_502_cascade", "cap_retries");
		await chaos("upstream_502_cascade");
		const out = await run("silent-1", { diagnosis: "down", scenario: "silent" });

		expect(out.proposal.source).toBe("kedb");
		expect(out.verification).toMatchObject({ verdict: "inconclusive", lines: 0, knownErrorId: null, health: { status: "HEALING" } });
		expect(await openIncidents()).toBe(1);
		expect(await knownError(id)).toMatchObject({ status: "active", verifiedCount: 1, failedCount: 0 });
		expect(await triage().guardChecks("silent-1")).toContainEqual(expect.objectContaining({ phase: "verify", name: "escalated_to_human", passed: false }));
	});

	it("reads only lines logged after the fix: the burst itself is not evidence", async () => {
		await chaos("db_pool_exhaustion");
		const stub = triage();
		const applied = await stub.applyRemediation("watermark-1", "reduce_worker_concurrency", { kind: "policy" });
		if (applied.status !== "applied") throw new Error("expected the fix to apply");
		const observation = await remediationTarget(stub, SID, { kind: "simulated", scenario: "heals" }, env.TARGET).observe({ appliedAtMs: applied.appliedAtMs, incidentStartedAtMs: 0 });
		expect(observation).toEqual({ status: "observed", window: { lines: 0, failing: 0 }, control: "closed_system" });
		const verification = await stub.verifyHealing("watermark-1", { appliedAtMs: applied.appliedAtMs, actionId: "reduce_worker_concurrency", templates: [], knownErrorId: null, notes: NOTES, observation });
		expect(verification).toMatchObject({ verdict: "inconclusive", lines: 0 });
		const telemetry = (await stub.guardChecks("watermark-1")).find((c) => c.name === "post_action_telemetry");
		expect(telemetry?.detail).toBe(`0 lines logged after the fix at ${new Date(applied.appliedAtMs).toISOString()}, 0 WARN or ERROR`);
	});

	it("survives step retries: lookup, emit and verify converge, and verified_count counts each run once", async () => {
		const id = await learn("retry-learn", "upstream_502_cascade", "cap_retries");
		await chaos("upstream_502_cascade");
		const stub = triage();
		const { templates } = await stub.collectTelemetry();

		const lookups = [await stub.lookupKnownError("retry-1", templates), await stub.lookupKnownError("retry-1", templates)];
		expect(lookups[1]).toEqual(lookups[0]);
		expect(lookups[0]).toMatchObject({ hit: true, knownErrorId: id });

		const applied = await stub.applyRemediation("retry-1", "cap_retries", { kind: "policy" });
		if (applied.status !== "applied") throw new Error("expected the fix to apply");
		expect(await stub.emitPostAction("retry-1", applied.appliedAtMs, "heals")).toBe(6);
		const logsAfterFirst = (await stub.state()).logs.length;
		expect(await stub.emitPostAction("retry-1", applied.appliedAtMs, "heals")).toBe(6);
		expect((await stub.state()).logs.length).toBe(logsAfterFirst);

		const observation = await remediationTarget(stub, SID, { kind: "simulated", scenario: "heals" }, env.TARGET).observe({ appliedAtMs: applied.appliedAtMs, incidentStartedAtMs: 0 });
		const request = { appliedAtMs: applied.appliedAtMs, actionId: "cap_retries" as const, templates, knownErrorId: id, notes: NOTES, observation };
		const first = await stub.verifyHealing("retry-1", request);
		const corpus = (await stub.state()).byKind;
		const second = await stub.verifyHealing("retry-1", request);
		expect((await stub.state()).byKind).toEqual(corpus);
		expect(first).toMatchObject({ verdict: "verified", replayed: false });
		expect(second).toEqual({ ...first, replayed: true });
		expect(await knownError(id)).toMatchObject({ verifiedCount: 2 });

		const verifyRows = (await stub.guardChecks("retry-1")).filter((c) => c.phase === "verify" || c.phase === "kedb");
		expect(verifyRows.map((c) => `${c.phase}/${c.name}`)).toEqual(["kedb/source", "kedb/kedb_match", "verify/post_action_telemetry", "verify/healing_verified", "verify/kedb_update", "verify/escalated_to_human"]);
	});
});
