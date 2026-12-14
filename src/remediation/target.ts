import type { PostActionScenario } from "../core/chaos";
import type { Telemetry } from "../core/diagnosis";
import { effectKey, type Effect, type EffectReceipt, type RemediationTarget, type TargetSpec } from "../core/effects";

export function remediationTarget(env: Env, spec: TargetSpec): RemediationTarget {
	switch (spec.kind) {
		case "simulated":
			return simulatedTarget(env, spec.scenario);
	}
}

function simulatedTarget(env: Env, scenario: PostActionScenario): RemediationTarget {
	const triage = () => env.MY_DURABLE_OBJECT.getByName("triage");
	return {
		kind: "simulated",
		collectTelemetry: async (): Promise<Telemetry> => triage().collectTelemetry(),
		perform: async (effect: Effect): Promise<EffectReceipt> => ({
			key: effectKey(effect),
			observedLines: await triage().emitPostAction(effect.runId, effect.appliedAtMs, scenario),
		}),
	};
}
