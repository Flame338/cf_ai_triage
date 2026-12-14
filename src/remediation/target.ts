import type { RemediationParams } from "../core/boundaries";
import type { PostActionScenario } from "../core/chaos";
import { RequestBudget } from "../core/cloudflare-api";
import { decodeCloudflareConfig } from "../core/cloudflare-config";
import type { Telemetry } from "../core/diagnosis";
import { decodeTargetToggle, effectKey, targetSpecOf, type Effect, type EffectReceipt, type Observation, type RemediationTarget, type Since, type TargetSpec } from "../core/effects";
import { cloudflareTarget, type HttpDeps } from "./cloudflare-target";

export type SandboxStub = ReturnType<Env["SANDBOXES"]["getByName"]>;

/** REMEDIATION_TARGET is not in wrangler.jsonc, so every run uses the simulator until an operator sets it to "cloudflare". */
export function targetSpecFor(params: RemediationParams, env: object): TargetSpec {
	return targetSpecOf(params, decodeTargetToggle(Reflect.get(env, "REMEDIATION_TARGET")));
}

export function remediationTarget(sandbox: SandboxStub, spec: TargetSpec, env: object = {}, http: HttpDeps = liveHttp): RemediationTarget {
	switch (spec.kind) {
		case "simulated":
			return simulatedTarget(sandbox, spec.scenario);
		case "cloudflare": {
			const config = decodeCloudflareConfig(env);
			if (!config.ok) throw new Error(config.error);
			// Incidents are still detected by the simulator; only effects and observation reach Cloudflare.
			return { collectTelemetry: async (): Promise<Telemetry> => sandbox.collectTelemetry(), ...cloudflareTarget(sandbox, config.value, http) };
		}
	}
}

/** One budget per isolate: the API's 1,200 requests per 5 minutes are counted across every run this isolate serves. */
const liveHttp: HttpDeps = { fetch: (input, init) => fetch(input, init), now: () => Date.now(), sleep: (ms) => scheduler.wait(ms), budget: new RequestBudget() };

function simulatedTarget(sandbox: SandboxStub, scenario: PostActionScenario): RemediationTarget {
	return {
		kind: "simulated",
		collectTelemetry: async (): Promise<Telemetry> => sandbox.collectTelemetry(),
		perform: async (effect: Effect): Promise<EffectReceipt> => {
			const key = effectKey(effect);
			const receipt: EffectReceipt = { key, status: "performed", observedLines: await sandbox.emitPostAction(effect.runId, effect.appliedAtMs, scenario) };
			return (await sandbox.effectOutbox({ op: "settle", key, receipt }))?.receipt ?? receipt;
		},
		observe: async ({ appliedAtMs }: Since): Promise<Observation> => ({ status: "observed", window: await sandbox.observePostAction(appliedAtMs), control: null }),
	};
}
