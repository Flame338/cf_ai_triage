import type { ActionId } from "../../src/core/actions";
import { remediationTarget } from "../../src/remediation/target";
import { sandbox, visit } from "./session";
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
		return { target: remediationTarget(sandbox(), { kind: "simulated", scenario: outcome }), effect, since };
	},
	async settle() {},
});
