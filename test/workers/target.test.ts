import { beforeEach, describe, expect, it } from "vitest";
import { remediationTarget } from "../../src/remediation/target";
import { env } from "cloudflare:test";
import { SID, sandbox, visit } from "./session";

const BASE = "https://triage.test";

function triage() {
	return sandbox();
}

describe("simulated RemediationTarget", () => {
	beforeEach(async () => {
		expect((await visit(`${BASE}/api/reset`, { method: "POST" })).status).toBe(200);
	});

	it("collects the same telemetry the Durable Object summarizes", async () => {
		expect((await visit(`${BASE}/api/chaos/upstream_502_cascade`, { method: "POST" })).status).toBe(200);
		const target = remediationTarget(triage(), SID, { kind: "simulated", scenario: "heals" }, env.TARGET);
		expect(target.kind).toBe("simulated");
		expect(await target.collectTelemetry()).toEqual(await triage().collectTelemetry());
	});

	it("performs an effect once however often the step is replayed", async () => {
		expect((await visit(`${BASE}/api/chaos/upstream_502_cascade`, { method: "POST" })).status).toBe(200);
		const applied = await triage().applyRemediation("target-1", "cap_retries", { kind: "policy" });
		if (applied.status !== "applied") throw new Error("expected the fix to apply");
		const target = remediationTarget(triage(), SID, { kind: "simulated", scenario: "persists" }, env.TARGET);
		const effect = { runId: "target-1", actionId: "cap_retries" as const, appliedAtMs: applied.appliedAtMs, fence: applied.fence };

		const first = await target.perform(effect);
		const logs = (await triage().state()).logs;
		const second = await target.perform(effect);

		expect(first).toEqual({ key: "target-1/cap_retries", status: "performed", observedLines: 6 });
		expect(second).toEqual(first);
		expect((await triage().state()).logs).toEqual(logs);
		expect(logs.filter((l: { id: string }) => l.id.includes("post-target-1")).every((l: { failureType: string | null }) => l.failureType === "upstream_502_cascade")).toBe(true);
	});

	it("observes nothing when the scenario is silent", async () => {
		expect((await visit(`${BASE}/api/chaos/upstream_502_cascade`, { method: "POST" })).status).toBe(200);
		const target = remediationTarget(triage(), SID, { kind: "simulated", scenario: "silent" }, env.TARGET);
		const receipt = await target.perform({ runId: "target-2", actionId: "cap_retries", appliedAtMs: Date.now(), fence: 0 });
		expect(receipt).toEqual({ key: "target-2/cap_retries", status: "performed", observedLines: 0 });
	});
});

describe("verify-healing after a skipped effect", () => {
	it("is inconclusive and escalates with the target's reason, leaving the KEDB alone", async () => {
		expect((await visit(`${BASE}/api/reset`, { method: "POST" })).status).toBe(200);
		expect((await visit(`${BASE}/api/chaos/upstream_502_cascade`, { method: "POST" })).status).toBe(200);
		const applied = await triage().applyRemediation("skip-verify", "cap_retries", { kind: "policy" });
		if (applied.status !== "applied") throw new Error("expected the fix to apply");
		const reason = "the target did not carry out the fix: nothing to roll back";
		const verification = await triage().verifyHealing("skip-verify", { appliedAtMs: applied.appliedAtMs, actionId: "cap_retries", templates: [], knownErrorId: null, notes: { summary: "", rootCause: "" }, observation: { status: "unavailable", reason } });
		expect(verification).toMatchObject({ verdict: "inconclusive", lines: 0, knownErrorId: null, health: { status: "HEALING" } });
		const checks = (await triage().guardChecks("skip-verify")).filter((c) => c.phase === "verify");
		expect(checks.map(({ name, passed, detail }) => ({ name, passed, detail }))).toEqual([
			{ name: "post_action_telemetry", passed: false, detail: reason },
			{ name: "healing_verified", passed: false, detail: "inconclusive: health stays HEALING" },
			{ name: "kedb_update", passed: true, detail: "unchanged: nothing to judge the fix by" },
			{ name: "escalated_to_human", passed: false, detail: `${reason}; a human must check whether it worked` },
		]);
	});
});
