import type { ActionId } from "../../src/core/actions";
import { priceRequest } from "../../src/core/target-api";
import { remediationTarget, resetEverything } from "../../src/remediation/target";
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { SID, sandbox, visit } from "./session";
import { describeRemediationTargetContract, type Arranged, type Outcome } from "./target-contract";

const BASE = "https://triage.test";

const health = async () => (await sandbox().state()).health;

async function openIncidentAndApply(runId: string, actionId: ActionId) {
	const post = (path: string) => visit(`${BASE}${path}`, { method: "POST" });
	if ((await post("/api/reset")).status !== 200 || (await post("/api/chaos/upstream_502_cascade")).status !== 200) throw new Error("could not open an incident");
	const applied = await sandbox().applyRemediation(runId, actionId, { kind: "human", by: "contract" });
	if (applied.status !== "applied") throw new Error(`expected ${actionId} to apply: ${applied.reason}`);
	const incidentStartedAtMs = (await sandbox().collectTelemetry()).health.startedAtMs;
	return { effect: { runId, actionId, appliedAtMs: applied.appliedAtMs, fence: applied.fence }, since: { appliedAtMs: applied.appliedAtMs, incidentStartedAtMs } };
}

describeRemediationTargetContract({
	name: "simulated",
	failureType: "upstream_502_cascade",
	incident: () => remediationTarget(sandbox(), SID, { kind: "simulated", scenario: "heals" }, env.TARGET),
	health,
	failing: async () => (await health()).status !== "HEALTHY",
	async arrange(outcome: Outcome, runId: string): Promise<Arranged> {
		const { effect, since } = await openIncidentAndApply(runId, "cap_retries");
		return { target: remediationTarget(sandbox(), SID, { kind: "simulated", scenario: outcome }, env.TARGET), effect, since };
	},
	async settle() {},
});

describeRemediationTargetContract({
	name: "service",
	failureType: "bad_config_deploy",
	incident: () => remediationTarget(sandbox(), SID, { kind: "service" }, env.TARGET),
	health,
	failing: async () => (await env.TARGET.handle(SID, priceRequest(0))).status >= 500,
	outcomes: ["heals", "persists"],
	async arrange(outcome: Outcome, runId: string): Promise<Arranged> {
		const post = (path: string) => visit(`${BASE}${path}`, { method: "POST" });
		const reset = await post("/api/reset");
		const broken = await post("/api/chaos/bad_config_deploy");
		if (reset.status !== 200 || broken.status !== 200) throw new Error("could not break the checkout API");
		// Pushing the bad config twice means the rollback lands on a version that is still broken.
		if (outcome === "persists") await env.TARGET.deploy(SID, 2, (await broken.json<{ burst: number }>()).burst);
		const applied = await sandbox().applyRemediation(runId, "rollback_config", { kind: "policy" });
		if (applied.status !== "applied") throw new Error(`expected rollback_config to apply: ${applied.reason}`);
		const incidentStartedAtMs = (await sandbox().collectTelemetry()).health.startedAtMs;
		const effect = { runId, actionId: "rollback_config" as const, appliedAtMs: applied.appliedAtMs, fence: applied.fence };
		return { target: remediationTarget(sandbox(), SID, { kind: "service" }, env.TARGET), effect, since: { appliedAtMs: applied.appliedAtMs, incidentStartedAtMs } };
	},
	async settle() {},
});

describe("resetEverything", () => {
	it("puts both the sandbox and the checkout API back to healthy", async () => {
		await resetEverything(sandbox(), SID, env.TARGET);
		expect(await remediationTarget(sandbox(), SID, { kind: "service" }, env.TARGET).break("bad_config_deploy")).toMatchObject({ ok: true });
		await resetEverything(sandbox(), SID, env.TARGET);
		expect((await health()).status).toBe("HEALTHY");
		expect((await env.TARGET.handle(SID, priceRequest(0))).status).toBe(200);
	});
});
