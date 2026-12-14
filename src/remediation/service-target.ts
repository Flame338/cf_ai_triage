import type { Health } from "../core/chaos";
import { summarizeTelemetry, type Telemetry } from "../core/diagnosis";
import { effectKey, type Effect, type EffectReceipt, type Observation, type RemediationTarget, type Since } from "../core/effects";
import { errorLines } from "../core/real-target";
import { priceRequest, TARGET_BURST_SIZE, type TargetApi, type TargetRequest } from "../core/target-api";

/** Sends one burst of real price requests to the checkout API and drops the bodies; the target records each status itself. */
export async function sendBurst(api: TargetApi, sandbox: string): Promise<void> {
	await Promise.all(
		Array.from({ length: TARGET_BURST_SIZE }, async (_, i) => {
			const response = await api.handle(sandbox, priceRequest(i));
			await response.body?.cancel();
		}),
	);
}

/**
 * The checkout API in target/, reached through the TARGET service binding. Telemetry is its error log since the incident
 * began, the effect is a config rollback, and the observation is a fresh burst judged by its 5xx count: the API logs
 * no errors when healthy, so any 5xx fails the fix.
 */
export function serviceTarget(api: TargetApi, sandbox: string, health: () => Promise<Health>, record: (requests: TargetRequest[]) => Promise<unknown>): RemediationTarget {
	return {
		kind: "service",
		async collectTelemetry(): Promise<Telemetry> {
			const now = await health();
			const errors = await api.recentErrors(sandbox, now.startedAtMs);
			return summarizeTelemetry(now, errorLines(errors, "target-"));
		},
		async perform(effect: Effect): Promise<EffectReceipt> {
			const key = effectKey(effect);
			if (effect.actionId !== "rollback_config") return { key, status: "skipped", reason: `${effect.actionId} has no effect on the checkout API; only rollback_config does` };
			const result = await api.rollback(sandbox, key);
			if (result.status === "nothing_to_roll_back") return { key, status: "skipped", reason: `nothing to roll back: config v${result.activeVersion} is the only live version` };
			return { key, status: "performed", observedLines: 0 };
		},
		async observe({ appliedAtMs }: Since): Promise<Observation> {
			await sendBurst(api, sandbox);
			const stats = await api.stats(sandbox, appliedAtMs);
			await record(await api.recentRequests(sandbox, appliedAtMs));
			return { status: "observed", window: { lines: stats.requests, failing: stats.errors5xx }, control: "closed_system" };
		},
	};
}
