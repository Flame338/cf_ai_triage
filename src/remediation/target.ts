import type { PostActionScenario } from "../core/chaos";
import type { Telemetry } from "../core/diagnosis";
import { effectKey, type Effect, type EffectReceipt, type Observation, type RemediationTarget, type Since, type TargetSpec } from "../core/effects";
import type { TargetApi } from "../core/target-api";
import { serviceTarget } from "./service-target";

export type SandboxStub = ReturnType<Env["SANDBOXES"]["getByName"]>;

export function remediationTarget(sandbox: SandboxStub, sandboxId: string, spec: TargetSpec, checkout: TargetApi): RemediationTarget {
	switch (spec.kind) {
		case "simulated":
			return simulatedTarget(sandbox, spec.scenario);
		case "service":
			return serviceTarget(checkout, sandboxId, async () => (await sandbox.collectTelemetry()).health, (requests) => sandbox.recordTargetRequests(requests));
	}
}

function simulatedTarget(sandbox: SandboxStub, scenario: PostActionScenario): RemediationTarget {
	return {
		kind: "simulated",
		collectTelemetry: async (): Promise<Telemetry> => sandbox.collectTelemetry(),
		perform: async (effect: Effect): Promise<EffectReceipt> => ({ key: effectKey(effect), status: "performed", observedLines: await sandbox.emitPostAction(effect.runId, effect.appliedAtMs, scenario) }),
		observe: async ({ appliedAtMs }: Since): Promise<Observation> => ({ status: "observed", window: await sandbox.observePostAction(appliedAtMs), control: "closed_system" }),
	};
}
