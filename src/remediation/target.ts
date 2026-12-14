import type { RemediationParams } from "../core/boundaries";
import type { PostActionScenario } from "../core/chaos";
import { RequestBudget } from "../core/cloudflare-api";
import { decodeCloudflareConfig } from "../core/cloudflare-config";
import type { Telemetry } from "../core/diagnosis";
import { decodeTargetToggle, effectKey, targetSpecOf, type Effect, type EffectReceipt, type Observation, type RemediationTarget, type Since, type TargetSpec } from "../core/effects";
import { cloudflareTarget, type HttpDeps } from "./cloudflare-target";

export type SandboxStub = ReturnType<Env["SANDBOXES"]["getByName"]>;

export function targetSpecFor(params: RemediationParams, env: object): TargetSpec {
	return targetSpecOf(params, decodeTargetToggle(Reflect.get(env, "REMEDIATION_TARGET")));
}

export function remediationTarget(sandbox: SandboxStub, spec: TargetSpec, env: object = {}, http: HttpDeps = isolateHttp): RemediationTarget {
	switch (spec.kind) {
		case "simulated":
			return simulatedTarget(sandbox, spec.scenario);
		case "cloudflare": {
			const config = decodeCloudflareConfig(env);
			if (!config.ok) throw new Error(config.error);
			return { collectTelemetry: simulatedTelemetry(sandbox), ...cloudflareTarget(sandbox, config.value, http) };
		}
	}
}

const isolateBudget = new RequestBudget();
const isolateHttp: HttpDeps = { fetch: (input, init) => fetch(input, init), now: () => Date.now(), sleep: (ms) => scheduler.wait(ms), budget: isolateBudget };

function simulatedTelemetry(sandbox: SandboxStub): () => Promise<Telemetry> {
	return async () => sandbox.collectTelemetry();
}

function simulatedTarget(sandbox: SandboxStub, scenario: PostActionScenario): RemediationTarget {
	return {
		kind: "simulated",
		collectTelemetry: simulatedTelemetry(sandbox),
		perform: async (effect: Effect): Promise<EffectReceipt> => {
			const key = effectKey(effect);
			const receipt: EffectReceipt = { key, status: "performed", observedLines: await sandbox.emitPostAction(effect.runId, effect.appliedAtMs, scenario) };
			return (await sandbox.effectOutbox({ op: "settle_once", key, receipt }))?.receipt ?? receipt;
		},
		observe: async ({ appliedAtMs }: Since): Promise<Observation> => ({ status: "observed", window: await sandbox.observePostAction(appliedAtMs), control: "closed_system" }),
	};
}
