import type { Health } from "../core/chaos";
import type { ChaosResult } from "../core/console";
import { summarizeTelemetry, type Telemetry } from "../core/diagnosis";
import { effectKey, type BreakResult, type Effect, type EffectReceipt, type Observation, type RemediationTarget, type Since } from "../core/effects";
import { errorLines, isRealFailureType, type RealFailureType } from "../core/real-target";
import type { FailureType } from "../core/seed";
import { BROKEN_CONFIG_VERSION, priceRequest, TARGET_BURST_SIZE, type TargetApi, type TargetError, type TargetRequest } from "../core/target-api";

export interface ServiceSandbox {
	health(): Promise<Health>;
	recordRequests(requests: TargetRequest[]): Promise<unknown>;
	open(failureType: RealFailureType): Promise<ChaosResult>;
	reserveReset(): Promise<number>;
	reset(fence: number): Promise<unknown>;
	settle(burst: number, errors: TargetError[] | null): Promise<ChaosResult>;
}

const unavailable = (error: unknown) => ({ ok: false, unavailable: `the checkout API did not answer: ${error instanceof Error ? error.message : String(error)}` }) as const;

/** Sends one burst of real price requests to the checkout API and drops the bodies; the target records each status itself. */
async function sendBurst(api: TargetApi, sandbox: string): Promise<void> {
	await Promise.all(
		Array.from({ length: TARGET_BURST_SIZE }, async (_, i) => {
			const response = await api.handle(sandbox, priceRequest(i));
			await response.body?.cancel();
		}),
	);
}

/**
 * The checkout API in target/, reached through the TARGET service binding. Telemetry is its error log since the incident
 * began, the effect is either a config rollback or an irreversible price-cache purge, and the observation is a fresh burst
 * judged by its 5xx count: the API logs no errors when healthy, so any 5xx fails the fix.
 */
export function serviceTarget(api: TargetApi, sandbox: string, ledger: ServiceSandbox): RemediationTarget {
	const restore = (fence: number) => api.reset(sandbox, fence).then(() => undefined, () => undefined);
	return {
		kind: "service",
		async break(failureType: FailureType): Promise<BreakResult> {
			if (!isRealFailureType(failureType)) return { ok: false, unavailable: `${failureType} is not a real checkout API failure` };
			const reserved = await ledger.open(failureType);
			if (!reserved.ok) return reserved;
			const { burst, state } = reserved;
			try {
				if (failureType === "bad_config_deploy") await api.deploy(sandbox, BROKEN_CONFIG_VERSION, burst);
				else await api.poisonCache(sandbox, burst);
				await sendBurst(api, sandbox);
				const recorded = await ledger.settle(burst, await api.recentErrors(sandbox, state.health.startedAtMs));
				if (!recorded.ok) await restore(burst);
				return recorded;
			} catch (error) {
				await restore(burst);
				await ledger.settle(burst, null).catch(() => undefined);
				return unavailable(error);
			}
		},
		async reset(): Promise<void> {
			const fence = await ledger.reserveReset();
			await restore(fence);
			await ledger.reset(fence);
		},
		async collectTelemetry(): Promise<Telemetry> {
			const now = await ledger.health();
			const errors = await api.recentErrors(sandbox, now.startedAtMs);
			const failureType = isRealFailureType(now.failureType) ? now.failureType : "bad_config_deploy";
			return summarizeTelemetry(now, errorLines(errors, "target-", failureType));
		},
		async perform(effect: Effect): Promise<EffectReceipt> {
			const key = effectKey(effect);
			if (effect.actionId === "rollback_config") {
				const result = await api.rollback(sandbox, key, effect.fence);
				if (result.status === "superseded") return { key, status: "skipped", reason: "a reset and a newer break replaced this incident's config" };
				if (result.status === "nothing_to_roll_back") return { key, status: "skipped", reason: `nothing to roll back: config v${result.activeVersion} is the only live version` };
				return { key, status: "performed", observedLines: 0 };
			}
			if (effect.actionId === "purge_price_cache") {
				const result = await api.purgeCache(sandbox, key, effect.fence);
				if (result.status === "superseded") return { key, status: "skipped", reason: "a reset and a newer break replaced this incident's state" };
				return { key, status: "performed", observedLines: 0 };
			}
			return { key, status: "skipped", reason: `${effect.actionId} has no effect on the checkout API; only rollback_config and purge_price_cache do` };
		},
		async observe({ appliedAtMs }: Since): Promise<Observation> {
			await sendBurst(api, sandbox);
			const stats = await api.stats(sandbox, appliedAtMs);
			await ledger.recordRequests(await api.recentRequests(sandbox, appliedAtMs));
			return { status: "observed", window: { lines: stats.requests, failing: stats.errors5xx }, control: "closed_system" };
		},
	};
}
