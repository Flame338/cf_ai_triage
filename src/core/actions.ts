import type { FailureType } from "./seed";

export type ActionScope = "component" | "service";

export interface ActionSpec {
	failureType: FailureType | readonly FailureType[] | null;
	label: string;
	reversible: boolean;
	scope: ActionScope;
}

export const ACTIONS = {
	terminate_idle_transactions: {
		failureType: "db_pool_exhaustion",
		label: "Terminate idle-in-transaction sessions older than 60 seconds and set idle_in_transaction_session_timeout",
		reversible: false,
		scope: "component",
	},
	reduce_worker_concurrency: {
		failureType: "db_pool_exhaustion",
		label: "Reduce worker concurrency in the service holding the most pool connections",
		reversible: true,
		scope: "component",
	},
	enable_circuit_breaker: {
		failureType: "upstream_502_cascade",
		label: "Enable the circuit breaker on the failing upstream and serve stale cached responses",
		reversible: true,
		scope: "component",
	},
	cap_retries: {
		failureType: "upstream_502_cascade",
		label: "Cut retries to one with jittered backoff and a 10 percent retry budget",
		reversible: true,
		scope: "component",
	},
	scale_out_lower_concurrency: {
		failureType: "oom_memory_leak",
		label: "Lower per-pod concurrency and add replicas while the leak is found",
		reversible: true,
		scope: "component",
	},
	rollback_config: {
		failureType: ["bad_config_deploy", "silent_pricing_bug"],
		label: "Roll the checkout API's pricing config back to the previous version",
		reversible: true,
		scope: "component",
	},
	purge_price_cache: {
		failureType: "corrupted_price_cache",
		label: "Purge the checkout API's materialized price cache so quotes recompute from base config",
		reversible: false,
		scope: "component",
	},
	enable_discounts_circuit_breaker: {
		failureType: "upstream_discounts_outage",
		label: "Open the checkout API's discounts circuit breaker and serve static fallback pricing",
		reversible: true,
		scope: "component",
	},
	rollback_last_deploy: {
		failureType: null,
		label: "Redeploy the previous release artifact",
		reversible: true,
		scope: "service",
	},
} as const satisfies Record<string, ActionSpec>;

export type ActionId = keyof typeof ACTIONS;

export const ACTION_IDS: readonly ActionId[] = [
	"terminate_idle_transactions",
	"reduce_worker_concurrency",
	"enable_circuit_breaker",
	"cap_retries",
	"scale_out_lower_concurrency",
	"rollback_config",
	"purge_price_cache",
	"enable_discounts_circuit_breaker",
	"rollback_last_deploy",
];

export function isActionId(value: unknown): value is ActionId {
	return typeof value === "string" && ACTION_IDS.some((id) => id === value);
}

export function actionTreats(spec: ActionSpec, failureType: FailureType | null): boolean {
	if (spec.failureType === null) return true;
	if (failureType === null) return false;
	return Array.isArray(spec.failureType) ? spec.failureType.includes(failureType) : spec.failureType === failureType;
}
