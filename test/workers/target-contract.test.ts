import { ALLOWED_LATENESS_MS, CONTROL_WINDOW_MS, OBSERVE_WINDOW_MS } from "../../src/core/cloudflare-api";
import type { ActionId } from "../../src/core/actions";
import { remediationTarget } from "../../src/remediation/target";
import { ENV, FakeCloudflare } from "./fake-cloudflare";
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

const outbox = async (key: string) => sandbox().effectOutbox({ op: "read", key });

describeRemediationTargetContract({
	name: "simulated",
	async arrange(outcome: Outcome, runId: string): Promise<Arranged> {
		const { effect, since } = await openIncidentAndApply(runId, "cap_retries");
		return { target: remediationTarget(sandbox(), { kind: "simulated", scenario: outcome }), effect, since };
	},
	async settle() {},
	outbox,
});

// The real adapter against an in-memory Cloudflare API. A gated job swaps this harness for one that
// arranges outcomes on a staging Worker and settles by sleeping out the allowed lateness.
const fakes = new Map<string, FakeCloudflare>();

describeRemediationTargetContract({
	name: "cloudflare",
	async arrange(outcome: Outcome, runId: string): Promise<Arranged> {
		const { effect, since } = await openIncidentAndApply(runId, "rollback_last_deploy");
		const fake = new FakeCloudflare(since.appliedAtMs + 1_000);
		fake.log(since.incidentStartedAtMs - CONTROL_WINDOW_MS, CONTROL_WINDOW_MS, 1_000, 20);
		if (outcome === "heals") fake.log(since.appliedAtMs, OBSERVE_WINDOW_MS, 400, 8);
		if (outcome === "persists") fake.log(since.appliedAtMs, OBSERVE_WINDOW_MS, 400, 160);
		fakes.set(runId, fake);
		return { target: remediationTarget(sandbox(), { kind: "cloudflare" }, ENV, fake.deps()), effect, since };
	},
	async settle({ effect, since }: Arranged) {
		const fake = fakes.get(effect.runId);
		if (fake === undefined) throw new Error(`no fake for ${effect.runId}`);
		fake.now = since.appliedAtMs + OBSERVE_WINDOW_MS + ALLOWED_LATENESS_MS;
	},
	outbox,
});
