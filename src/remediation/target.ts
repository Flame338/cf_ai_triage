import type { FailureType } from "../core/seed";
import type { PostActionScenario } from "../core/chaos";
import type { Telemetry } from "../core/diagnosis";
import { isSimulatedFailureType } from "../core/chaos";
import { compensationKey, effectKey, type BreakResult, type Effect, type EffectReceipt, type Observation, type RemediationTarget, type Since, type TargetSpec } from "../core/effects";
import type { TargetApi } from "../core/target-api";
import { serviceTarget } from "./service-target";

export type SandboxStub = ReturnType<Env["SANDBOXES"]["getByName"]>;

export function remediationTarget(sandbox: SandboxStub, sandboxId: string, spec: TargetSpec, checkout: TargetApi): RemediationTarget {
	switch (spec.kind) {
		case "simulated":
			return simulatedTarget(sandbox, spec.scenario);
		case "service":
			return serviceTarget(checkout, sandboxId, {
				health: async () => (await sandbox.collectTelemetry()).health,
				recordRequests: (requests) => sandbox.recordTargetRequests(requests),
				open: (failureType) => sandbox.chaos(failureType),
				reserveReset: () => sandbox.reserveReset(),
				reset: (fence) => sandbox.reset(fence),
				settle: (burst, errors) => sandbox.settleBreak(burst, errors),
			});
	}
}

export async function resetEverything(sandbox: SandboxStub, sandboxId: string, checkout: TargetApi): Promise<void> {
	await remediationTarget(sandbox, sandboxId, { kind: "service" }, checkout).reset();
}

function simulatedTarget(sandbox: SandboxStub, scenario: PostActionScenario): RemediationTarget {
	return {
		kind: "simulated",
		break: async (failureType: FailureType): Promise<BreakResult> => (isSimulatedFailureType(failureType) ? sandbox.chaos(failureType) : { ok: false, unavailable: `${failureType} is not a simulated failure` }),
		reset: async (): Promise<void> => {
			await sandbox.reset(await sandbox.reserveReset());
		},
		collectTelemetry: async (): Promise<Telemetry> => sandbox.collectTelemetry(),
		perform: async (effect: Effect): Promise<EffectReceipt> => ({ key: effectKey(effect), status: "performed", observedLines: await sandbox.emitPostAction(effect.runId, effect.appliedAtMs, scenario) }),
		compensate: async (effect: Effect): Promise<EffectReceipt> => ({ key: compensationKey(effect), status: "performed", observedLines: 0 }),
		observe: async ({ appliedAtMs }: Since): Promise<Observation> => ({ status: "observed", window: await sandbox.observePostAction(appliedAtMs), control: "closed_system" }),
	};
}
