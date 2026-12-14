import type { ActionId } from "./actions";
import type { RemediationParams } from "./boundaries";
import type { PostActionScenario } from "./chaos";
import type { Telemetry } from "./diagnosis";

export type TargetSpec = { kind: "simulated"; scenario: PostActionScenario };

export interface Effect {
	runId: string;
	actionId: ActionId;
	appliedAtMs: number;
}

export interface EffectReceipt {
	key: string;
	observedLines: number;
}

export interface RemediationTarget {
	readonly kind: TargetSpec["kind"];
	collectTelemetry(): Promise<Telemetry>;
	perform(effect: Effect): Promise<EffectReceipt>;
}

export function targetSpecOf(params: RemediationParams): TargetSpec {
	return { kind: "simulated", scenario: params.scenario };
}

export function effectKey({ runId, actionId }: Effect): string {
	return `${runId}/${actionId}`;
}
