import type { ActionId } from "../../src/core/actions";
import { remediationTarget } from "../../src/remediation/target";
import { env } from "cloudflare:test";
import { SID, sandbox, visit } from "./session";
import { describeRemediationTargetContract, type Arranged, type Outcome } from "./target-contract";

const BASE = "https://triage.test";

async function openIncidentAndApply(runId: string, actionId: ActionId) {
	const post = (path: string) => visit(`${BASE}${path}`, { method: "POST" });
	if ((await post("/api/reset")).status !== 200 || (await post("/api/chaos/upstream_502_cascade")).status !== 200) throw new Error("could not open an incident");
	const applied = await sandbox().applyRemediation(runId, actionId, { kind: "human", by: "contract" });
	if (applied.status !== "applied") throw new Error(`expected ${actionId} to apply: ${applied.reason}`);
	const incidentStartedAtMs = (await sandbox().collectTelemetry()).health.startedAtMs;
	return { effect: { runId, actionId, appliedAtMs: applied.appliedAtMs }, since: { appliedAtMs: applied.appliedAtMs, incidentStartedAtMs } };
}

describeRemediationTargetContract({
	name: "simulated",
	async arrange(outcome: Outcome, runId: string): Promise<Arranged> {
		const { effect, since } = await openIncidentAndApply(runId, "cap_retries");
		return { target: remediationTarget(sandbox(), SID, { kind: "simulated", scenario: outcome }, env.TARGET), effect, since };
	},
	async settle() {},
});

describeRemediationTargetContract({
	name: "service",
	outcomes: ["heals", "persists"],
	async arrange(outcome: Outcome, runId: string): Promise<Arranged> {
		const post = (path: string) => visit(`${BASE}${path}`, { method: "POST" });
		if ((await post("/api/reset")).status !== 200 || (await post("/api/chaos/bad_config_deploy")).status !== 200) throw new Error("could not break the checkout API");
		// Pushing the bad config twice means the rollback lands on a version that is still broken.
		if (outcome === "persists") await env.TARGET.deploy(SID, 2);
		const applied = await sandbox().applyRemediation(runId, "rollback_config", { kind: "policy" });
		if (applied.status !== "applied") throw new Error(`expected rollback_config to apply: ${applied.reason}`);
		const incidentStartedAtMs = (await sandbox().collectTelemetry()).health.startedAtMs;
		const effect = { runId, actionId: "rollback_config" as const, appliedAtMs: applied.appliedAtMs };
		return { target: remediationTarget(sandbox(), SID, { kind: "service" }, env.TARGET), effect, since: { appliedAtMs: applied.appliedAtMs, incidentStartedAtMs } };
	},
	async settle() {},
});
