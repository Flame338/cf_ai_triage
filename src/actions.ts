import type { FailureType } from "./seed";

/**
 * Every remediation the diagnosis step may propose. The model must pick one of these ids;
 * anything else is rejected and, after one retry, the workflow asks a human instead.
 */
export const ACTIONS = {
	terminate_idle_transactions: {
		failureType: "db_pool_exhaustion",
		label: "Terminate idle-in-transaction sessions older than 60 seconds and set idle_in_transaction_session_timeout",
	},
	reduce_worker_concurrency: {
		failureType: "db_pool_exhaustion",
		label: "Reduce worker concurrency in the service holding the most pool connections",
	},
	enable_circuit_breaker: {
		failureType: "upstream_502_cascade",
		label: "Enable the circuit breaker on the failing upstream and serve stale cached responses",
	},
	cap_retries: {
		failureType: "upstream_502_cascade",
		label: "Cut retries to one with jittered backoff and a 10 percent retry budget",
	},
	scale_out_lower_concurrency: {
		failureType: "oom_memory_leak",
		label: "Lower per-pod concurrency and add replicas while the leak is found",
	},
	rollback_last_deploy: {
		failureType: null,
		label: "Redeploy the previous release artifact",
	},
} as const satisfies Record<string, { failureType: FailureType | null; label: string }>;

export type ActionId = keyof typeof ACTIONS;

export const ACTION_IDS: readonly ActionId[] = ["terminate_idle_transactions", "reduce_worker_concurrency", "enable_circuit_breaker", "cap_retries", "scale_out_lower_concurrency", "rollback_last_deploy"];

export function isActionId(value: unknown): value is ActionId {
	return typeof value === "string" && ACTION_IDS.some((id) => id === value);
}
