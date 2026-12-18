import { env, introspectWorkflowInstance } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import type { ActionId } from "../../src/core/actions";
import { searchQueryFor } from "../../src/core/diagnosis";
import { projectRun } from "../../src/core/console";
import { priceRequest, TARGET_HEADERS, type TargetApi, type TargetRequest } from "../../src/core/target-api";
import { remediationTarget, resetEverything } from "../../src/remediation/target";
import type { RemediationResult } from "../../src/index";
import { createRun, sandbox, sessionId, SID, visit } from "./session";

const BASE = "https://triage.test";
const OTHER = sessionId("00000000-0000-4000-8000-0000000000b2");
const post = (path: string, body?: unknown, sid = SID) => visit(`${BASE}${path}`, { method: "POST", body: body === undefined ? undefined : JSON.stringify(body) }, sid);

type Diagnosed = Extract<RemediationResult, { status: "diagnosed" }>;

interface RunOptions {
	diagnosis: ActionId | "down";
	fallback?: ActionId | "down";
	approval?: { approved: boolean; by: string };
	sid?: typeof SID;
}

const proposed = (actionId: ActionId) => ({ status: "proposed", diagnosis: { actionId, confidence: 0.9, summary: "Checkout answers 500.", rootCause: "Config v2 stores the discount as a string.", rationale: "The errors began with the config push." }, attempts: 1, neurons: 0 });

async function run(id: string, { diagnosis, fallback = "down", approval, sid = SID }: RunOptions): Promise<Diagnosed> {
	await using instance = await introspectWorkflowInstance(env.REMEDIATION_WORKFLOW, id);
	await instance.modify(async (m) => {
		await m.disableRetryDelays();
		await m.disableSleeps();
		if (diagnosis === "down") await m.mockStepError({ name: "llama-diagnose" }, new Error("Workers AI unavailable"));
		else await m.mockStepResult({ name: "llama-diagnose" }, proposed(diagnosis));
		if (fallback === "down") await m.mockStepError({ name: "llama-diagnose-fallback" }, new Error("Workers AI unavailable"));
		else await m.mockStepResult({ name: "llama-diagnose-fallback" }, proposed(fallback));
		if (approval !== undefined) await m.mockEvent({ type: "approval", payload: approval });
	});
	await createRun({ id, params: { target: "service" } }, sid);
	await instance.waitForStatus("complete");
	const output = (await instance.getOutput()) as RemediationResult;
	if (output.status !== "diagnosed") throw new Error(`expected a diagnosis, got ${output.status}`);
	return output;
}

function deployingThrough(deploy: TargetApi["deploy"], reset: TargetApi["reset"] = (sandboxId, fence) => env.TARGET.reset(sandboxId, fence)): TargetApi {
	return {
		handle: (sandboxId, request) => env.TARGET.handle(sandboxId, request),
		runBurst: (sandboxId, count) => env.TARGET.runBurst(sandboxId, count),
		deploy,
		rollback: (sandboxId, key, fence) => env.TARGET.rollback(sandboxId, key, fence),
		poisonCache: (sandboxId, fence) => env.TARGET.poisonCache(sandboxId, fence),
		purgeCache: (sandboxId, key, fence) => env.TARGET.purgeCache(sandboxId, key, fence),
		breakUpstream: (sandboxId, fence) => env.TARGET.breakUpstream(sandboxId, fence),
		enableCircuitBreaker: (sandboxId, key, fence) => env.TARGET.enableCircuitBreaker(sandboxId, key, fence),
		reset,
		recentErrors: (sandboxId, sinceMs) => env.TARGET.recentErrors(sandboxId, sinceMs),
		stats: (sandboxId, sinceMs) => env.TARGET.stats(sandboxId, sinceMs),
		recentRequests: (sandboxId, sinceMs) => env.TARGET.recentRequests(sandboxId, sinceMs),
		capabilityToken: (sandboxId) => env.TARGET.capabilityToken(sandboxId),
		inspectState: (sandboxId) => env.TARGET.inspectState(sandboxId),
	};
}

async function probe(sid = SID): Promise<number[]> {
	const statuses: number[] = [];
	for (let i = 0; i < 5; i++) {
		const response = await env.TARGET.handle(sid, priceRequest(i));
		await response.body?.cancel();
		statuses.push(response.status);
	}
	return statuses;
}

const evidence = async (sid = SID) => ((await (await visit(`${BASE}/api/real-app/requests`, undefined, sid)).json()) as { requests: TargetRequest[] }).requests;
const capability = async (sid = SID) => ((await (await visit(`${BASE}/api/real-app/capability`, undefined, sid)).json()) as { url: string }).url;

describe("the real app", () => {
	beforeEach(async () => {
		for (const sid of [SID, OTHER]) {
			expect((await post("/api/kill-switch", { enabled: false }, sid)).status).toBe(200);
			expect((await post("/api/reset", undefined, sid)).status).toBe(200);
		}
		expect((await visit(`${BASE}/api/known-errors`, { method: "DELETE" })).status).toBe(200);
	});

	it("breaks for real: deploy v2 makes pricing throw, and the incident opens from the errors the target logged", async () => {
		expect(await probe()).toEqual([200, 200, 200, 200, 200]);
		const res = await post("/api/chaos/bad_config_deploy");
		expect(res.status).toBe(200);
		expect(await res.json()).toMatchObject({ ok: true, lines: 20 });
		const state = await sandbox().state();
		expect(state.health).toMatchObject({ status: "DEGRADED", failureType: "bad_config_deploy" });
		expect(state.logs.at(-1)).toMatchObject({ title: "checkout-api ERROR", body: expect.stringContaining("ERROR GET /price failed: TypeError: config.discount.toFixed is not a function (config v2)") });
		expect(await probe()).toEqual([500, 500, 500, 500, 500]);
		expect((await post("/api/chaos/bad_config_deploy")).status).toBe(409);

		const started = await post("/api/remediations");
		expect(await started.json()).toMatchObject({ target: "service" });

		const searchRes = await visit(`${BASE}/api/search?q=discount.toFixed+is+not+a+function&limit=20`);
		expect(searchRes.status).toBe(200);
		const search = (await searchRes.json()) as { results: { id: string; kind: string; collapsedCount?: number }[] };
		expect(search.results[0]).toMatchObject({ id: "rb-bad-config-deploy", kind: "runbook" });
		const logHits = search.results.filter((r) => r.kind === "log");
		expect(logHits).toHaveLength(1);
		expect(logHits[0].collapsedCount).toBe(20);
	});

	it("goes break, diagnose, approve, rollback, verified, with a real 5xx rate of zero", async () => {
		expect((await post("/api/chaos/bad_config_deploy")).status).toBe(200);
		expect((await post("/api/kill-switch", { enabled: true })).status).toBe(200);
		const out = await run("real-heal", { diagnosis: "rollback_config", approval: { approved: true, by: "oncall" } });

		expect(out.templates).toEqual(["ERROR GET /price failed: TypeError: config.discount.toFixed is not a function (config v2)"]);
		expect(out.decision.verdict).toBe("require_approval");
		expect(out.approval).toEqual({ status: "approved", by: "oncall" });
		expect(out.applied).toMatchObject({ status: "applied", actionId: "rollback_config" });
		expect(out.verification).toMatchObject({ verdict: "verified", lines: 20, failing: 0, health: { status: "HEALTHY" } });
		expect(await probe()).toEqual([200, 200, 200, 200, 200]);

		const checks = await sandbox().guardChecks("real-heal");
		expect(checks.find((c) => c.name === "post_action_telemetry")?.detail).toMatch(/^20 lines logged after the fix at .*, 0 WARN or ERROR; 20\/20 payload invariants satisfied$/);
	});

	it("logs the verify burst's requests after the errors, so the incident log shows the errors stop", async () => {
		expect((await post("/api/chaos/bad_config_deploy")).status).toBe(200);
		const out = await run("real-log", { diagnosis: "rollback_config" });
		expect(out.verification).toMatchObject({ verdict: "verified", lines: 20 });

		const logs = (await sandbox().state()).logs;
		expect(logs.filter((l) => l.title === "checkout-api ERROR")).toHaveLength(20);
		const recovered = logs.slice(-20);
		expect(recovered.every((l) => l.title === "checkout-api INFO" && / INFO GET \/price 200 \(config v1\)$/.test(l.body))).toBe(true);
		const times = recovered.map((l) => l.createdAtMs);
		expect(times).toEqual([...times].sort((x, y) => x - y));
	});

	it("leaves the errors in place when the human rejects the rollback", async () => {
		expect((await post("/api/chaos/bad_config_deploy")).status).toBe(200);
		expect((await post("/api/kill-switch", { enabled: true })).status).toBe(200);
		const out = await run("real-reject", { diagnosis: "rollback_config", approval: { approved: false, by: "oncall" } });
		expect(out.approval).toEqual({ status: "rejected", by: "oncall" });
		expect(out.applied).toBeNull();
		expect(await probe()).toEqual([500, 500, 500, 500, 500]);
		expect((await sandbox().state()).health.status).toBe("DEGRADED");
	});

	it("breaks and heals two sandboxes separately", async () => {
		expect((await post("/api/chaos/bad_config_deploy")).status).toBe(200);
		expect((await post("/api/chaos/bad_config_deploy", undefined, OTHER)).status).toBe(200);
		expect(await probe(OTHER)).toEqual([500, 500, 500, 500, 500]);

		const out = await run("real-split", { diagnosis: "rollback_config" });
		expect(out.decision.verdict).toBe("auto");
		expect(out.verification).toMatchObject({ verdict: "verified", failing: 0 });
		expect(await probe()).toEqual([200, 200, 200, 200, 200]);
		expect(await probe(OTHER)).toEqual([500, 500, 500, 500, 500]);
		expect((await sandbox(OTHER).state()).health.status).toBe("DEGRADED");

		const other = await run("real-split-other", { diagnosis: "rollback_config", sid: OTHER });
		expect(other.verification).toMatchObject({ verdict: "verified" });
		expect(await probe(OTHER)).toEqual([200, 200, 200, 200, 200]);
	});

	it("remembers the fix: a second break takes the KEDB fast path with the model down", async () => {
		expect((await post("/api/chaos/bad_config_deploy")).status).toBe(200);
		const learned = await run("real-learn", { diagnosis: "rollback_config" });
		expect(learned.proposal.source).toBe("llama");
		const knownErrorId = learned.verification?.knownErrorId;
		expect(knownErrorId).toBe("ke-real-learn");

		expect((await post("/api/chaos/bad_config_deploy")).status).toBe(200);
		const fast = await run("real-fast", { diagnosis: "down" });
		expect(fast.proposal).toMatchObject({ source: "kedb", match: { hit: true, knownErrorId, actionId: "rollback_config" } });
		expect(fast.verification).toMatchObject({ verdict: "verified", knownErrorId });
		expect(await probe()).toEqual([200, 200, 200, 200, 200]);
	});

	it("fails a rollback that lands on a version still broken, and leaves the system DEGRADED", async () => {
		const broken = await post("/api/chaos/bad_config_deploy");
		expect(broken.status).toBe(200);
		await env.TARGET.deploy(SID, 2, (await broken.json<{ burst: number }>()).burst);
		const out = await run("real-persists", { diagnosis: "rollback_config" });
		expect(out.verification).toMatchObject({ verdict: "failed", lines: 20, failing: 20, health: { status: "DEGRADED" } });
	});

	it("fails a redeploy of the same artifact: the bad config stays live", async () => {
		expect((await post("/api/chaos/bad_config_deploy")).status).toBe(200);
		const out = await run("real-wrong-action", { diagnosis: "rollback_last_deploy", approval: { approved: true, by: "oncall" } });
		expect(out.verification).toMatchObject({ verdict: "failed", knownErrorId: null, health: { status: "DEGRADED" } });
		expect(out.fallback).toBeUndefined();
		expect(await probe()).toEqual([500, 500, 500, 500, 500]);
	});

	it("does nothing to the target for an action the checkout API cannot carry out", async () => {
		expect((await post("/api/chaos/bad_config_deploy")).status).toBe(200);
		const target = remediationTarget(sandbox(), SID, { kind: "service" }, env.TARGET);
		const receipt = await target.perform({ runId: "real-noop", actionId: "cap_retries", appliedAtMs: Date.now(), fence: 0 });
		expect(receipt).toEqual({
			key: "real-noop/cap_retries",
			status: "skipped",
			reason: "cap_retries has no effect on the checkout API; only rollback_config, purge_price_cache, enable_discounts_circuit_breaker and rollback_last_deploy do",
		});
		expect(await probe()).toEqual([500, 500, 500, 500, 500]);
	});

	it("falls back from a poisoned known error to the slow path in the same run and heals", async () => {
		expect((await post("/api/chaos/bad_config_deploy")).status).toBe(200);
		const learned = await run("real-poison-learn", { diagnosis: "rollback_config" });
		const knownErrorId = learned.verification?.knownErrorId ?? "";
		expect(await (await post(`/api/known-errors/${knownErrorId}/poison`)).json()).toEqual({ poisoned: knownErrorId, actionId: "rollback_last_deploy" });
		expect((await post(`/api/known-errors/${knownErrorId}/poison`)).status).toBe(409);
		expect((await post("/api/known-errors/ke-nope/poison")).status).toBe(404);

		expect((await post("/api/chaos/bad_config_deploy")).status).toBe(200);
		const out = await run("real-poison", { diagnosis: "down", fallback: "rollback_config", approval: { approved: true, by: "oncall" } });

		expect(out.proposal).toMatchObject({ source: "kedb", match: { knownErrorId, actionId: "rollback_last_deploy" } });
		expect(out.decision.verdict).toBe("require_approval");
		expect(out.verification).toMatchObject({ verdict: "failed", knownErrorId });
		expect(out.fallback?.plan).toMatchObject({ kind: "fallback", compensate: true });
		expect(out.fallback?.compensation).toEqual({ key: "real-poison/rollback_last_deploy/undo", status: "performed", observedLines: 0 });
		expect(out.fallback?.attempt?.proposal).toMatchObject({ source: "llama", outcome: { status: "proposed", diagnosis: { actionId: "rollback_config" } } });
		expect(out.fallback?.attempt?.decision.verdict).toBe("auto");
		expect(out.fallback?.attempt?.applied).toMatchObject({ status: "applied", actionId: "rollback_config" });
		expect(out.fallback?.attempt?.verification).toMatchObject({ verdict: "verified", knownErrorId: "ke-real-poison-fallback", health: { status: "HEALTHY" } });
		expect(await probe()).toEqual([200, 200, 200, 200, 200]);

		const entries = await sandbox().knownErrors();
		expect(entries.find((e) => e.id === knownErrorId)).toMatchObject({ status: "demoted", actionId: "rollback_last_deploy", failedCount: 1 });
		expect(entries.find((e) => e.id === "ke-real-poison-fallback")).toMatchObject({ status: "active", actionId: "rollback_config", verifiedCount: 1 });

		const checks = await sandbox().guardChecks("real-poison");
		expect(checks.map((c) => `${c.phase}/${c.name}`)).toEqual(expect.arrayContaining(["verify/kedb_update", "fallback/kedb_demoted", "fallback/slow_path_fallback", "fallback/compensation", "fallback:decide/disruption_budget", "fallback:apply/permission", "fallback:verify/healing_verified"]));
		expect(checks.find((c) => c.phase === "fallback:decide" && c.name === "disruption_budget")?.detail).toBe("1 of 2 remediations already applied to this incident");

		const view = projectRun("real-poison", "complete", checks, await sandbox().runProposal("real-poison"), 0);
		expect(view.path).toBe("llama");
		expect(view.fallback).toMatchObject({ state: "retrying", compensation: { passed: true } });
		expect(view.stages.find((s) => s.stage === "verify")?.state).toBe("done");
	});

	it("ends a run needs_human with the reason when the target does not answer", async () => {
		expect((await post("/api/chaos/bad_config_deploy")).status).toBe(200);
		await using instance = await introspectWorkflowInstance(env.REMEDIATION_WORKFLOW, "real-down");
		await instance.modify(async (m) => {
			await m.disableRetryDelays();
			await m.mockStepError({ name: "collect-telemetry" }, new Error("TARGET is unreachable"));
		});
		await createRun({ id: "real-down", params: { target: "service" } });
		await instance.waitForStatus("complete");
		const out = (await instance.getOutput()) as RemediationResult;
		expect(out).toMatchObject({
			status: "diagnosed",
			health: { status: "DEGRADED" },
			proposal: { source: "llama", outcome: { status: "needs_human", reason: "the target did not answer", errors: ["TARGET is unreachable"] } },
			decision: { verdict: "deny" },
			applied: null,
		});
	});

	it("answers 503 to the break button when the target does not answer, and opens no incident", async () => {
		const down: TargetApi = {
			handle: () => Promise.reject(new Error("unreachable")),
			runBurst: () => Promise.reject(new Error("unreachable")),
			deploy: () => Promise.reject(new Error("unreachable")),
			rollback: () => Promise.reject(new Error("unreachable")),
			poisonCache: () => Promise.reject(new Error("unreachable")),
			purgeCache: () => Promise.reject(new Error("unreachable")),
			breakUpstream: () => Promise.reject(new Error("unreachable")),
			enableCircuitBreaker: () => Promise.reject(new Error("unreachable")),
			reset: () => Promise.reject(new Error("unreachable")),
			recentErrors: () => Promise.reject(new Error("unreachable")),
			stats: () => Promise.reject(new Error("unreachable")),
			recentRequests: () => Promise.reject(new Error("unreachable")),
			capabilityToken: () => Promise.reject(new Error("unreachable")),
			inspectState: () => Promise.reject(new Error("unreachable")),
		};
		expect(await remediationTarget(sandbox(), SID, { kind: "service" }, down).break("bad_config_deploy")).toEqual({ ok: false, unavailable: "the checkout API did not answer: unreachable" });
		expect((await sandbox().state()).health.status).toBe("HEALTHY");
	});

	it("deploys nothing when an incident is already open", async () => {
		expect((await post("/api/chaos/upstream_502_cascade")).status).toBe(200);
		expect((await post("/api/chaos/bad_config_deploy")).status).toBe(409);
		expect(await probe()).toEqual([200, 200, 200, 200, 200]);
		expect((await sandbox().state()).health.failureType).toBe("upstream_502_cascade");
	});

	it("leaves the checkout API healthy when a reset lands while the break is deploying", async () => {
		const racing = deployingThrough(async (sandboxId, version, fence) => {
			const deployed = await env.TARGET.deploy(sandboxId, version, fence);
			await sandbox().reset(await sandbox().reserveReset());
			return deployed;
		});
		const result = await remediationTarget(sandbox(), SID, { kind: "service" }, racing).break("bad_config_deploy");
		expect(result).toMatchObject({ ok: false, health: { status: "HEALTHY" } });
		expect(await probe()).toEqual([200, 200, 200, 200, 200]);
	});

	it("keeps a newer break's config when a break that a reset overtook settles late", async () => {
		const overtaken = deployingThrough(async (sandboxId, version, fence) => {
			expect((await post("/api/reset")).status).toBe(200);
			expect((await post("/api/chaos/bad_config_deploy")).status).toBe(200);
			return env.TARGET.deploy(sandboxId, version, fence);
		});
		expect(await remediationTarget(sandbox(), SID, { kind: "service" }, overtaken).break("bad_config_deploy")).toMatchObject({ ok: false });
		expect((await sandbox().state()).health).toMatchObject({ status: "DEGRADED", failureType: "bad_config_deploy" });
		expect(await probe()).toEqual([500, 500, 500, 500, 500]);
	});

	it("leaves a break that opens inside a reset in place, incident and bad config together", async () => {
		const midReset = deployingThrough(
			(sandboxId, version, fence) => env.TARGET.deploy(sandboxId, version, fence),
			async (sandboxId, fence) => {
				expect((await post("/api/chaos/bad_config_deploy")).status).toBe(200);
				return env.TARGET.reset(sandboxId, fence);
			},
		);
		await resetEverything(sandbox(), SID, midReset);
		expect((await sandbox().state()).health).toMatchObject({ status: "DEGRADED", failureType: "bad_config_deploy" });
		expect(await probe()).toEqual([500, 500, 500, 500, 500]);
	});

	it("refuses a late rollback from a run whose incident a reset and a newer break replaced", async () => {
		expect((await post("/api/chaos/bad_config_deploy")).status).toBe(200);
		const applied = await sandbox().applyRemediation("real-late", "rollback_config", { kind: "policy" });
		if (applied.status !== "applied") throw new Error(applied.reason);
		expect((await post("/api/reset")).status).toBe(200);
		expect((await post("/api/chaos/bad_config_deploy")).status).toBe(200);
		const target = remediationTarget(sandbox(), SID, { kind: "service" }, env.TARGET);
		const effect = { runId: "real-late", actionId: "rollback_config" as const, appliedAtMs: applied.appliedAtMs, fence: applied.fence };
		expect(await target.perform(effect)).toMatchObject({ status: "skipped" });
		expect((await sandbox().state()).health).toMatchObject({ status: "DEGRADED", failureType: "bad_config_deploy" });
		expect(await probe()).toEqual([500, 500, 500, 500, 500]);
	});

	it("puts the checkout API back on the good config when the sandbox is reset", async () => {
		expect((await post("/api/chaos/bad_config_deploy")).status).toBe(200);
		expect((await post("/api/reset")).status).toBe(200);
		expect(await probe()).toEqual([200, 200, 200, 200, 200]);
	});

	it("shows each request the checkout API recorded, with its error and stack, only to the sandbox it belongs to", async () => {
		expect((await post("/api/chaos/bad_config_deploy")).status).toBe(200);
		const res = await visit(`${BASE}/api/real-app/requests`);
		expect(res.headers.get("Cache-Control")).toBe("no-store");
		const mine = ((await res.json()) as { requests: TargetRequest[] }).requests.filter((r) => r.status === 500);
		expect(mine.length).toBeGreaterThanOrEqual(20);
		expect(mine[0]).toMatchObject({ route: "GET /price", configVersion: 2, source: "triage", error: "TypeError: config.discount.toFixed is not a function" });
		expect(mine[0].requestId).toMatch(/^[0-9a-f-]{36}$/);
		expect(mine[0].stack).toContain("TypeError");
		const ids = new Set(mine.map((r) => r.requestId));
		expect((await evidence(OTHER)).some((r) => ids.has(r.requestId))).toBe(false);
	});

	it("keeps showing requests logged more than 15 minutes ago instead of going blank on reload", async () => {
		expect((await post("/api/chaos/bad_config_deploy")).status).toBe(200);
		const target = env.TARGET;
		const seen: number[] = [];
		const spy: TargetApi = {
			handle: (id, req) => target.handle(id, req),
			runBurst: (id, count) => target.runBurst(id, count),
			deploy: (id, v, fence) => target.deploy(id, v, fence),
			rollback: (id, k, fence) => target.rollback(id, k, fence),
			poisonCache: (id, fence) => target.poisonCache(id, fence),
			purgeCache: (id, k, fence) => target.purgeCache(id, k, fence),
			breakUpstream: (id, fence) => target.breakUpstream(id, fence),
			enableCircuitBreaker: (id, k, fence) => target.enableCircuitBreaker(id, k, fence),
			reset: (id, fence) => target.reset(id, fence),
			recentErrors: (id, since) => target.recentErrors(id, since),
			stats: (id, since) => target.stats(id, since),
			recentRequests: (id, since) => {
				seen.push(since);
				return target.recentRequests(id, since);
			},
			capabilityToken: (id) => target.capabilityToken(id),
			inspectState: (id) => target.inspectState(id),
		};
		const { realAppRequests } = await import("../../src/http/real-app");
		const result = await realAppRequests(spy, SID);
		expect(seen).toEqual([0]);
		expect("requests" in result && result.requests.length).toBeGreaterThanOrEqual(20);
	});

	it("gives each sandbox its own capability URL, which serves that sandbox's API and shows up in its evidence as the visitor's call", async () => {
		const url = await capability();
		expect(url).toMatch(/^https:\/\/target\.test\/p\/[0-9a-f]{32}\/price\?/);
		expect(await capability()).toBe(url);
		expect(await capability(OTHER)).not.toBe(url);

		expect((await post("/api/chaos/bad_config_deploy")).status).toBe(200);
		const response = await env.TARGET.fetch(url);
		expect(response.status).toBe(500);
		const requestId = response.headers.get(TARGET_HEADERS.requestId);
		expect(response.headers.get(TARGET_HEADERS.configVersion)).toBe("2");
		expect((await evidence()).find((r) => r.requestId === requestId)).toMatchObject({ source: "public", status: 500 });
		expect((await evidence(OTHER)).some((r) => r.requestId === requestId)).toBe(false);
	});

	it("corrupted_price_cache pauses for approval organically with kill switch off, heals via purge_price_cache, and stays disjoint from bad_config_deploy in KEDB", async () => {
		expect((await post("/api/chaos/bad_config_deploy")).status).toBe(200);
		const configRun = await run("real-config-first", { diagnosis: "rollback_config" });
		expect(configRun.verification).toMatchObject({ verdict: "verified" });

		const broken = await post("/api/chaos/corrupted_price_cache");
		expect(broken.status).toBe(200);
		expect(await broken.json()).toMatchObject({ ok: true, lines: 20 });
		expect((await sandbox().state()).health).toMatchObject({ status: "DEGRADED", failureType: "corrupted_price_cache" });
		expect(await probe()).toEqual([500, 500, 500, 500, 500]);

		const searchRes = await visit(`${BASE}/api/search?q=price_cache+corrupt+SyntaxError&limit=10`);
		expect(searchRes.status).toBe(200);
		const search = (await searchRes.json()) as { results: { id: string; kind: string }[] };
		expect(search.results[0]).toMatchObject({ id: "rb-corrupted-price-cache", kind: "runbook" });

		const out = await run("real-cache-heal", { diagnosis: "purge_price_cache", approval: { approved: true, by: "oncall" } });
		expect(out.proposal.source).toBe("llama");
		expect(out.decision.verdict).toBe("require_approval");
		expect(out.decision.checks.find((c) => c.name === "reversible")?.passed).toBe(false);
		expect(out.decision.checks.find((c) => c.name === "kill_switch")?.passed).toBe(true);
		expect(out.approval).toEqual({ status: "approved", by: "oncall" });
		expect(out.applied).toMatchObject({ status: "applied", actionId: "purge_price_cache" });
		expect(out.verification).toMatchObject({ verdict: "verified", lines: 20, failing: 0, health: { status: "HEALTHY" } });
		expect(await probe()).toEqual([200, 200, 200, 200, 200]);

		expect((await post("/api/chaos/corrupted_price_cache")).status).toBe(200);
		const fast = await run("real-cache-fast", { diagnosis: "down", approval: { approved: true, by: "oncall" } });
		expect(fast.proposal).toMatchObject({ source: "kedb", match: { hit: true, actionId: "purge_price_cache" } });
		expect(fast.decision.verdict).toBe("require_approval");
		expect(fast.verification).toMatchObject({ verdict: "verified", lines: 20, failing: 0 });
		expect(await probe()).toEqual([200, 200, 200, 200, 200]);
	});

	it("refuses a stale purge_price_cache after a reset and a newer break (TOCTOU / fencing)", async () => {
		expect((await post("/api/chaos/corrupted_price_cache")).status).toBe(200);
		const applied = await sandbox().applyRemediation("real-cache-late", "purge_price_cache", { kind: "human", by: "oncall" });
		if (applied.status !== "applied") throw new Error(applied.reason);
		expect((await post("/api/reset")).status).toBe(200);
		expect((await post("/api/chaos/corrupted_price_cache")).status).toBe(200);
		const target = remediationTarget(sandbox(), SID, { kind: "service" }, env.TARGET);
		const effect = { runId: "real-cache-late", actionId: "purge_price_cache" as const, appliedAtMs: applied.appliedAtMs, fence: applied.fence };
		expect(await target.perform(effect)).toMatchObject({ status: "skipped" });
		expect(await probe()).toEqual([500, 500, 500, 500, 500]);

		expect((await post("/api/reset")).status).toBe(200);
		expect(await probe()).toEqual([200, 200, 200, 200, 200]);
	});

	it("upstream_discounts_outage cascades real 502s over the two-Worker chain, denies config rollback, recovers with fallback pricing, and learns in KEDB", async () => {
		expect((await post("/api/chaos/bad_config_deploy")).status).toBe(200);
		expect((await run("real-upstream-prior-config", { diagnosis: "rollback_config" })).verification).toMatchObject({ verdict: "verified" });

		const broken = await post("/api/chaos/upstream_discounts_outage");
		expect(broken.status).toBe(200);
		expect(await broken.json()).toMatchObject({ ok: true, lines: 20 });
		expect((await sandbox().state()).health).toMatchObject({ status: "DEGRADED", failureType: "upstream_discounts_outage" });
		expect(await probe()).toEqual([502, 502, 502, 502, 502]);
		expect(await probe(OTHER)).toEqual([200, 200, 200, 200, 200]);

		const url = await capability();
		const pub502 = await env.TARGET.fetch(url);
		expect(pub502.status).toBe(502);
		expect(await pub502.json()).toMatchObject({ error: "bad gateway", upstream: "discounts", upstreamStatus: 503 });
		const reqs502 = (await evidence()).filter((r) => r.status === 502);
		expect(reqs502.length).toBeGreaterThanOrEqual(20);
		expect(reqs502[0]).toMatchObject({ route: "GET /price", upstreamService: "discounts", upstreamStatus: 503 });
		expect(typeof reqs502[0].upstreamLatencyMs).toBe("number");

		const searchRes = await visit(`${BASE}/api/search?q=UpstreamError+discounts+503+circuit+breaker&limit=10`);
		expect(searchRes.status).toBe(200);
		const search = (await searchRes.json()) as { results: { id: string; kind: string }[] };
		expect(search.results[0]).toMatchObject({ id: "rb-upstream-discounts-outage", kind: "runbook" });

		const wrong = await run("real-upstream-wrong", { diagnosis: "rollback_config" });
		expect(wrong.decision.verdict).toBe("deny");
		expect(wrong.applied).toBeNull();
		expect(await probe()).toEqual([502, 502, 502, 502, 502]);

		const healed = await run("real-upstream-heal", { diagnosis: "enable_discounts_circuit_breaker" });
		expect(healed.proposal.source).toBe("llama");
		expect(healed.decision.verdict).toBe("auto");
		expect(healed.applied).toMatchObject({ status: "applied", actionId: "enable_discounts_circuit_breaker" });
		expect(healed.verification).toMatchObject({ verdict: "verified", lines: 20, failing: 0, health: { status: "HEALTHY" } });

		const pubFallback = await env.TARGET.fetch(url);
		expect(pubFallback.status).toBe(200);
		expect(pubFallback.headers.get(TARGET_HEADERS.pricingMode)).toBe("fallback");
		expect(await pubFallback.json()).toEqual({ sku: "sku-tee", qty: 1, currency: "USD", subtotal: "24.00", discount: "0.00%", total: "24.00", fallback: true });

		expect((await post("/api/chaos/upstream_discounts_outage")).status).toBe(200);
		const fast = await run("real-upstream-fast", { diagnosis: "down" });
		expect(fast.proposal).toMatchObject({ source: "kedb", match: { hit: true, actionId: "enable_discounts_circuit_breaker" } });
		expect(fast.verification).toMatchObject({ verdict: "verified", lines: 20, failing: 0 });

		expect((await post("/api/reset")).status).toBe(200);
		const pubLive = await env.TARGET.fetch(url);
		expect(pubLive.status).toBe(200);
		expect(pubLive.headers.get(TARGET_HEADERS.pricingMode)).toBe("live");
		expect(await pubLive.json()).toEqual({ sku: "sku-tee", qty: 1, currency: "USD", subtotal: "24.00", discount: "15.00%", total: "20.40" });
	});

	it("refuses a stale enable_discounts_circuit_breaker after a reset and a newer upstream break (fencing)", async () => {
		expect((await post("/api/chaos/upstream_discounts_outage")).status).toBe(200);
		const applied = await sandbox().applyRemediation("real-upstream-late", "enable_discounts_circuit_breaker", { kind: "policy" });
		if (applied.status !== "applied") throw new Error(applied.reason);
		expect((await post("/api/reset")).status).toBe(200);
		expect((await post("/api/chaos/upstream_discounts_outage")).status).toBe(200);
		const target = remediationTarget(sandbox(), SID, { kind: "service" }, env.TARGET);
		const effect = { runId: "real-upstream-late", actionId: "enable_discounts_circuit_breaker" as const, appliedAtMs: applied.appliedAtMs, fence: applied.fence };
		expect(await target.perform(effect)).toMatchObject({ status: "skipped" });
		expect(await probe()).toEqual([502, 502, 502, 502, 502]);
	});

	it("silent_pricing_bug returns 200 OK with negative totals, fails verification if invariants stay violated, heals via rollback_config, and stays disjoint in KEDB", async () => {
		expect((await post("/api/chaos/bad_config_deploy")).status).toBe(200);
		expect((await run("real-silent-prior-config", { diagnosis: "rollback_config" })).verification).toMatchObject({ verdict: "verified" });

		const broken = await post("/api/chaos/silent_pricing_bug");
		expect(broken.status).toBe(200);
		expect(await broken.json()).toMatchObject({ ok: true, lines: 20 });
		expect((await sandbox().state()).health).toMatchObject({ status: "DEGRADED", failureType: "silent_pricing_bug" });
		expect(await probe()).toEqual([200, 200, 200, 200, 200]);

		const url = await capability();
		const badPublic = await env.TARGET.fetch(url);
		expect(badPublic.status).toBe(200);
		expect(badPublic.headers.get(TARGET_HEADERS.configVersion)).toBe("3");
		expect(await badPublic.json()).toEqual({ sku: "sku-tee", qty: 1, currency: "USD", subtotal: "24.00", discount: "125.00%", total: "-6.00" });

		const telemetry = await remediationTarget(sandbox(), SID, { kind: "service" }, env.TARGET).collectTelemetry();
		const autoHits = await sandbox().search(searchQueryFor(telemetry), 3, "runbook");
		expect(autoHits[0]).toMatchObject({ id: "rb-silent-pricing-bug", kind: "runbook" });

		const searchRes = await visit(`${BASE}/api/search?q=InvariantError+pricing+invariants+total_negative+discount_out_of_range&limit=10`);
		expect(searchRes.status).toBe(200);
		const search = (await searchRes.json()) as { results: { id: string; kind: string }[] };
		expect(search.results[0]).toMatchObject({ id: "rb-silent-pricing-bug", kind: "runbook" });

		const burst = (await sandbox().state()).logs.at(-1)?.id.match(/^chaos-(\d+)-/)?.[1];
		await env.TARGET.deploy(SID, 3, Number(burst ?? 99));
		const failedRun = await run("real-silent-persists", { diagnosis: "rollback_config" });
		expect(failedRun.proposal.source).toBe("llama");
		expect(failedRun.verification).toMatchObject({ verdict: "failed", lines: 20, failing: 20, health: { status: "DEGRADED" } });
		const failedChecks = await sandbox().guardChecks("real-silent-persists");
		expect(failedChecks.find((c) => c.name === "post_action_telemetry")?.detail).toContain("20/20 payload invariants violated");

		const healed = await run("real-silent-heal", { diagnosis: "rollback_config" });
		expect(healed.proposal.source).toBe("llama");
		expect(healed.decision.verdict).toBe("auto");
		expect(healed.applied).toMatchObject({ status: "applied", actionId: "rollback_config" });
		expect(healed.verification).toMatchObject({ verdict: "verified", lines: 20, failing: 0, health: { status: "HEALTHY" } });
		const healedChecks = await sandbox().guardChecks("real-silent-heal");
		expect(healedChecks.find((c) => c.name === "post_action_telemetry")?.detail).toMatch(/0 WARN or ERROR; 20\/20 payload invariants satisfied$/);

		const fixedPublic = await env.TARGET.fetch(url);
		expect(fixedPublic.status).toBe(200);
		expect(fixedPublic.headers.get(TARGET_HEADERS.configVersion)).toBe("1");
		expect(await fixedPublic.json()).toEqual({ sku: "sku-tee", qty: 1, currency: "USD", subtotal: "24.00", discount: "15.00%", total: "20.40" });

		expect((await post("/api/chaos/silent_pricing_bug")).status).toBe(200);
		const fast = await run("real-silent-fast", { diagnosis: "down" });
		expect(fast.proposal).toMatchObject({ source: "kedb", match: { hit: true, knownErrorId: "ke-real-silent-heal", actionId: "rollback_config" } });
		expect(fast.verification).toMatchObject({ verdict: "verified", lines: 20, failing: 0 });
	});

	it("attaches actionDiff while awaiting approval and records metrics.neurons and totalMs on completed runs", async () => {
		expect((await post("/api/chaos/bad_config_deploy")).status).toBe(200);
		expect((await post("/api/kill-switch", { enabled: true })).status).toBe(200);

		await using first = await introspectWorkflowInstance(env.REMEDIATION_WORKFLOW, "real-diff-config");
		await first.modify(async (m) => {
			await m.disableRetryDelays();
			await m.disableSleeps();
			await m.mockStepResult({ name: "llama-diagnose" }, { ...proposed("rollback_config"), neurons: 185 });
		});
		await createRun({ id: "real-diff-config", params: { target: "service" } });
		await first.waitForStepResult({ name: "decide-approval" });

		const waitingConfigRes = await visit(`${BASE}/api/remediations/real-diff-config`);
		expect(waitingConfigRes.status).toBe(200);
		const waitingConfig = (await waitingConfigRes.json()) as { awaitingApproval: boolean; actionDiff: { actionId: string; beforeLabel: string; afterLabel: string; lines: { kind: string; text: string }[] } | null };
		expect(waitingConfig.awaitingApproval).toBe(true);
		expect(waitingConfig.actionDiff).toMatchObject({ actionId: "rollback_config", beforeLabel: "Config v2", afterLabel: "Config v1" });
		expect(waitingConfig.actionDiff?.lines).toContainEqual({ kind: "removed", text: '  "discount": "15%",' });
		expect(waitingConfig.actionDiff?.lines).toContainEqual({ kind: "added", text: '  "discount": 15,' });

		expect((await post("/api/remediations/real-diff-config/approval", { approved: true, by: "oncall" })).status).toBe(202);
		await first.waitForStatus("complete");

		const doneSlow = (await (await visit(`${BASE}/api/remediations/real-diff-config`)).json()) as { status: string; metrics: { neurons: number; totalMs: number | null }; actionDiff: unknown };
		expect(doneSlow.status).toBe("complete");
		expect(doneSlow.actionDiff).toBeNull();
		expect(doneSlow.metrics.neurons).toBe(185);
		expect(doneSlow.metrics.totalMs).toEqual(expect.any(Number));
		expect((doneSlow.metrics.totalMs ?? -1) >= 0).toBe(true);

		expect((await post("/api/kill-switch", { enabled: false })).status).toBe(200);
		expect((await post("/api/chaos/bad_config_deploy")).status).toBe(200);
		await using fast = await introspectWorkflowInstance(env.REMEDIATION_WORKFLOW, "real-diff-fast");
		await fast.modify(async (m) => {
			await m.disableRetryDelays();
			await m.disableSleeps();
			await m.mockStepError({ name: "llama-diagnose" }, new Error("Workers AI unavailable"));
		});
		await createRun({ id: "real-diff-fast", params: { target: "service" } });
		await fast.waitForStatus("complete");
		const doneFastRes = await visit(`${BASE}/api/remediations/real-diff-fast`);
		expect(doneFastRes.status).toBe(200);
		const doneFast = (await doneFastRes.json()) as { path: string; metrics: { neurons: number; totalMs: number | null } };
		expect(doneFast.path).toBe("kedb");
		expect(doneFast.metrics.neurons).toBe(0);
		expect(doneFast.metrics.totalMs).toEqual(expect.any(Number));

		expect((await post("/api/chaos/corrupted_price_cache")).status).toBe(200);
		await using cache = await introspectWorkflowInstance(env.REMEDIATION_WORKFLOW, "real-diff-cache");
		await cache.modify(async (m) => {
			await m.disableRetryDelays();
			await m.disableSleeps();
			await m.mockStepResult({ name: "llama-diagnose" }, { ...proposed("purge_price_cache"), neurons: 140 });
		});
		await createRun({ id: "real-diff-cache", params: { target: "service" } });
		await cache.waitForStepResult({ name: "decide-approval" });

		const waitingCache = (await (await visit(`${BASE}/api/remediations/real-diff-cache`)).json()) as { awaitingApproval: boolean; actionDiff: { actionId: string; beforeLabel: string; afterLabel: string; lines: { kind: string; text: string }[] } | null };
		expect(waitingCache.awaitingApproval).toBe(true);
		expect(waitingCache.actionDiff).toMatchObject({ actionId: "purge_price_cache", beforeLabel: "Live price_cache", afterLabel: "Purged price_cache" });
		expect(waitingCache.actionDiff?.lines).toContainEqual({ kind: "removed", text: '  "corrupt_rows": 4,' });
		expect(waitingCache.actionDiff?.lines).toContainEqual({ kind: "added", text: '  "corrupt_rows": 0,' });

		expect((await post("/api/remediations/real-diff-cache/approval", { approved: true, by: "oncall" })).status).toBe(202);
		await cache.waitForStatus("complete");
	});
});
