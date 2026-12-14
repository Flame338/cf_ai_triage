import { env, introspectWorkflowInstance } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import type { PostActionScenario } from "../../src/core/chaos";
import type { RemediationResult } from "../../src/index";
import { createRun, sandbox, visit } from "./session";

// Pins what verify-healing decides for each simulated scenario, through the whole Workflow,
// so the verdicts, guard-check wording and KEDB updates stay exactly as they were before the observe split.

const BASE = "https://triage.test";
const post = (path: string, body?: unknown) => visit(`${BASE}${path}`, { method: "POST", body: body === undefined ? undefined : JSON.stringify(body) });

async function run(id: string, scenario: PostActionScenario, diagnosis: "cap_retries" | "down") {
	await using instance = await introspectWorkflowInstance(env.REMEDIATION_WORKFLOW, id);
	await instance.modify(async (m) => {
		await m.disableRetryDelays();
		await m.disableSleeps();
		if (diagnosis === "down") await m.mockStepError({ name: "llama-diagnose" }, new Error("Workers AI unavailable"));
		else await m.mockStepResult({ name: "llama-diagnose" }, { status: "proposed", diagnosis: { actionId: diagnosis, confidence: 0.9, summary: "s", rootCause: "r", rationale: "x" }, attempts: 1 });
	});
	await createRun({ id, params: { scenario } });
	await instance.waitForStatus("complete");
	const output = (await instance.getOutput()) as RemediationResult;
	if (output.status !== "diagnosed" || output.applied?.status !== "applied") throw new Error("expected an applied fix");
	return { verification: output.verification, appliedAtMs: output.applied.appliedAtMs };
}

async function verifyChecks(runId: string) {
	return (await sandbox().guardChecks(runId)).filter((c) => c.phase === "verify").map(({ name, passed, detail }) => ({ name, passed, detail }));
}

async function kedb() {
	return (await sandbox().knownErrors()).map(({ id, actionId, status, verifiedCount, failedCount }) => ({ id, actionId, status, verifiedCount, failedCount }));
}

const at = (ms: number) => new Date(ms).toISOString();

describe("verify-healing pins", () => {
	beforeEach(async () => {
		expect((await post("/api/kill-switch", { enabled: false })).status).toBe(200);
		expect((await post("/api/reset")).status).toBe(200);
		expect((await visit(`${BASE}/api/known-errors`, { method: "DELETE" })).status).toBe(200);
		expect((await post("/api/chaos/upstream_502_cascade")).status).toBe(200);
	});

	it("heals: verified, HEALTHY, a new KEDB entry and a postmortem", async () => {
		const { verification, appliedAtMs } = await run("pin-heals", "heals", "cap_retries");
		expect(verification).toEqual({ verdict: "verified", lines: 6, failing: 0, knownErrorId: "ke-pin-heals", postmortemId: "pm-learned-pin-heals", health: expect.objectContaining({ status: "HEALTHY", failureType: null }), replayed: false });
		expect(await verifyChecks("pin-heals")).toEqual([
			{ name: "post_action_telemetry", passed: true, detail: `6 lines logged after the fix at ${at(appliedAtMs)}, 0 WARN or ERROR` },
			{ name: "healing_verified", passed: true, detail: "verified: HEALING -> HEALTHY; incident resolved" },
			{ name: "kedb_update", passed: true, detail: "retained cap_retries as ke-pin-heals" },
			{ name: "escalated_to_human", passed: true, detail: "not needed" },
		]);
		expect(await kedb()).toEqual([{ id: "ke-pin-heals", actionId: "cap_retries", status: "active", verifiedCount: 1, failedCount: 0 }]);
	});

	it("persists: failed, DEGRADED, nothing retained on the slow path", async () => {
		const { verification, appliedAtMs } = await run("pin-persists", "persists", "cap_retries");
		expect(verification).toEqual({ verdict: "failed", lines: 6, failing: 6, knownErrorId: null, postmortemId: null, health: expect.objectContaining({ status: "DEGRADED", failureType: "upstream_502_cascade" }), replayed: false });
		expect(await verifyChecks("pin-persists")).toEqual([
			{ name: "post_action_telemetry", passed: true, detail: `6 lines logged after the fix at ${at(appliedAtMs)}, 6 WARN or ERROR` },
			{ name: "healing_verified", passed: false, detail: "failed: HEALING -> DEGRADED; incident stays open" },
			{ name: "kedb_update", passed: false, detail: "not retained: cap_retries did not heal the system" },
			{ name: "escalated_to_human", passed: true, detail: "not needed" },
		]);
		expect(await kedb()).toEqual([]);
	});

	it("persists on the fast path: the known error is demoted", async () => {
		await run("pin-learn", "heals", "cap_retries");
		expect((await post("/api/chaos/upstream_502_cascade")).status).toBe(200);
		const { verification } = await run("pin-demote", "persists", "down");
		expect(verification).toMatchObject({ verdict: "failed", knownErrorId: "ke-pin-learn" });
		expect((await verifyChecks("pin-demote")).find((c) => c.name === "kedb_update")).toEqual({ name: "kedb_update", passed: false, detail: "demoted ke-pin-learn: its fix did not heal the system" });
		expect(await kedb()).toEqual([{ id: "ke-pin-learn", actionId: "cap_retries", status: "demoted", verifiedCount: 1, failedCount: 1 }]);
	});

	it("silent: inconclusive, still HEALING, escalated, KEDB untouched", async () => {
		const { verification, appliedAtMs } = await run("pin-silent", "silent", "cap_retries");
		expect(verification).toEqual({ verdict: "inconclusive", lines: 0, failing: 0, knownErrorId: null, postmortemId: null, health: expect.objectContaining({ status: "HEALING" }), replayed: false });
		expect(await verifyChecks("pin-silent")).toEqual([
			{ name: "post_action_telemetry", passed: false, detail: `0 lines logged after the fix at ${at(appliedAtMs)}, 0 WARN or ERROR` },
			{ name: "healing_verified", passed: false, detail: "inconclusive: health stays HEALING" },
			{ name: "kedb_update", passed: true, detail: "unchanged: nothing to judge the fix by" },
			{ name: "escalated_to_human", passed: false, detail: "no telemetry after the fix; a human must check whether it worked" },
		]);
		expect(await kedb()).toEqual([]);
	});
});
