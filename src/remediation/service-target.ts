import type { Health } from "../core/chaos";
import type { ChaosResult } from "../core/console";
import { summarizeTelemetry, type Telemetry } from "../core/diagnosis";
import { compensationKey, effectKey, type BreakResult, type Effect, type EffectReceipt, type Observation, type RemediationTarget, type Since } from "../core/effects";
import { evaluateRequestsInvariants } from "../core/invariants";
import { errorLines, isRealFailureType, type RealFailureType } from "../core/real-target";
import type { FailureType } from "../core/seed";
import { BROKEN_CONFIG_VERSION, SEMANTIC_BUG_CONFIG_VERSION, TARGET_BURST_SIZE, type TargetApi, type TargetError, type TargetRequest } from "../core/target-api";

export interface ServiceSandbox {
	health(): Promise<Health>;
	recordRequests(requests: TargetRequest[]): Promise<unknown>;
	open(failureType: RealFailureType): Promise<ChaosResult>;
	reserveReset(): Promise<number>;
	reset(fence: number): Promise<unknown>;
	settle(burst: number, errors: TargetError[] | null): Promise<ChaosResult>;
}

const unavailable = (error: unknown) => ({ ok: false, unavailable: `the checkout API did not answer: ${error instanceof Error ? error.message : String(error)}` }) as const;

async function sendBurst(api: TargetApi, sandbox: string): Promise<void> {
	await api.runBurst(sandbox, TARGET_BURST_SIZE);
}

async function collectErrors(api: TargetApi, sandbox: string, sinceMs: number): Promise<TargetError[]> {
	const [errors, requests] = await Promise.all([api.recentErrors(sandbox, sinceMs), api.recentRequests(sandbox, sinceMs)]);
	const invariantErrors = evaluateRequestsInvariants(requests).errors;
	return [...errors, ...invariantErrors].sort((a, b) => a.atMs - b.atMs);
}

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
				else if (failureType === "silent_pricing_bug") await api.deploy(sandbox, SEMANTIC_BUG_CONFIG_VERSION, burst);
				else if (failureType === "corrupted_price_cache") await api.poisonCache(sandbox, burst);
				else await api.breakUpstream(sandbox, burst);
				await sendBurst(api, sandbox);
				const recorded = await ledger.settle(burst, await collectErrors(api, sandbox, state.health.startedAtMs));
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
			if (now.status === "HEALTHY") return summarizeTelemetry(now, []);
			let errors = await collectErrors(api, sandbox, now.startedAtMs);
			if (errors.length === 0) {
				await sendBurst(api, sandbox);
				errors = await collectErrors(api, sandbox, now.startedAtMs);
			}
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
			if (effect.actionId === "enable_discounts_circuit_breaker") {
				const result = await api.enableCircuitBreaker(sandbox, key, effect.fence);
				if (result.status === "superseded") return { key, status: "skipped", reason: "a reset and a newer break replaced this incident's state" };
				return { key, status: "performed", observedLines: 0 };
			}
			if (effect.actionId === "rollback_last_deploy") return { key, status: "performed", observedLines: 0 };
			return {
				key,
				status: "skipped",
				reason: `${effect.actionId} has no effect on the checkout API; only rollback_config, purge_price_cache, enable_discounts_circuit_breaker and rollback_last_deploy do`,
			};
		},
		async compensate(effect: Effect): Promise<EffectReceipt> {
			const key = compensationKey(effect);
			if (effect.actionId === "rollback_last_deploy") return { key, status: "performed", observedLines: 0 };
			return { key, status: "skipped", reason: `the checkout API has no undo for ${effect.actionId}` };
		},
		async observe({ appliedAtMs }: Since): Promise<Observation> {
			await sendBurst(api, sandbox);
			const [stats, requests] = await Promise.all([api.stats(sandbox, appliedAtMs), api.recentRequests(sandbox, appliedAtMs)]);
			const { checked, failed, violations } = evaluateRequestsInvariants(requests);
			await ledger.recordRequests(requests);
			return {
				status: "observed",
				window: { lines: stats.requests, failing: stats.errors5xx },
				control: "closed_system",
				invariants: { checked, failed, violations },
			};
		},
	};
}
