import type { ActionId } from "./actions";
import type { RemediationParams } from "./boundaries";
import type { PostActionScenario } from "./chaos";
import type { Telemetry } from "./diagnosis";

/** Which system a run acts on. Only the simulator exists today; a real target joins this union. */
export type TargetSpec = { kind: "simulated"; scenario: PostActionScenario };

/** One remediation effect. `key` is stable per run and action, so a replayed step must change nothing. */
export interface Effect {
	key: string;
	runId: string;
	actionId: ActionId;
	appliedAtMs: number;
}

export interface EffectReceipt {
	key: string;
	observedLines: number;
}

/** The port between the workflow and the system it remediates: where telemetry comes from and where a fix lands. */
export interface RemediationTarget {
	readonly kind: TargetSpec["kind"];
	collectTelemetry(): Promise<Telemetry>;
	perform(effect: Effect): Promise<EffectReceipt>;
}

export function targetSpecOf(params: RemediationParams): TargetSpec {
	return { kind: "simulated", scenario: params.scenario };
}

export function effectKey(runId: string, actionId: ActionId): string {
	return `${runId}/${actionId}`;
}
