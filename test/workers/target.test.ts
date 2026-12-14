import { beforeEach, describe, expect, it } from "vitest";
import { remediationTarget } from "../../src/remediation/target";
import { sandbox, visit } from "./session";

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
		const target = remediationTarget(triage(), { kind: "simulated", scenario: "heals" });
		expect(target.kind).toBe("simulated");
		expect(await target.collectTelemetry()).toEqual(await triage().collectTelemetry());
	});

	it("performs an effect once however often the step is replayed", async () => {
		expect((await visit(`${BASE}/api/chaos/upstream_502_cascade`, { method: "POST" })).status).toBe(200);
		const applied = await triage().applyRemediation("target-1", "cap_retries", { kind: "policy" });
		if (applied.status !== "applied") throw new Error("expected the fix to apply");
		const target = remediationTarget(triage(), { kind: "simulated", scenario: "persists" });
		const effect = { runId: "target-1", actionId: "cap_retries" as const, appliedAtMs: applied.appliedAtMs };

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
		const target = remediationTarget(triage(), { kind: "simulated", scenario: "silent" });
		const receipt = await target.perform({ runId: "target-2", actionId: "cap_retries", appliedAtMs: Date.now() });
		expect(receipt).toEqual({ key: "target-2/cap_retries", status: "performed", observedLines: 0 });
	});
});
