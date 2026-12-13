import type { FailureType } from "./seed";

/** How far an action reaches: one component (a pool, an upstream, a deployment's pods) or the whole service. */
export type ActionScope = "component" | "service";

export interface ActionSpec {
	/** The failure this action treats; null means it applies to any failure. */
	failureType: FailureType | null;
	label: string;
	/** Whether the action can be undone afterwards, putting the system back as it was. */
	reversible: boolean;
	scope: ActionScope;
}

/**
 * Every remediation the diagnosis step may propose. The model must pick one of these ids;
 * anything else is rejected and, after one retry, the workflow asks a human instead.
 * `reversible` and `scope` are fixed per action and feed the approval policy in src/core/policy.ts.
 */
export const ACTIONS = {
	terminate_idle_transactions: {
		failureType: "db_pool_exhaustion",
		label: "Terminate idle-in-transaction sessions older than 60 seconds and set idle_in_transaction_session_timeout",
		// Terminated transactions roll back; their work is lost and cannot be restored.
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
	rollback_last_deploy: {
		failureType: null,
		label: "Redeploy the previous release artifact",
		// Can be rolled forward again, but every request is served by the redeployed release.
		reversible: true,
		scope: "service",
	},
} as const satisfies Record<string, ActionSpec>;

export type ActionId = keyof typeof ACTIONS;

export const ACTION_IDS: readonly ActionId[] = ["terminate_idle_transactions", "reduce_worker_concurrency", "enable_circuit_breaker", "cap_retries", "scale_out_lower_concurrency", "rollback_last_deploy"];

export function isActionId(value: unknown): value is ActionId {
	return typeof value === "string" && ACTION_IDS.some((id) => id === value);
}
