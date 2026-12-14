export const TARGET_SERVICE = "checkout-api";
/** The Free plan allows 32 service-binding calls per request: a burst plus the deploy or stats call stays under it. */
export const TARGET_BURST_SIZE = 20;
export const BROKEN_CONFIG_VERSION = 2;
export const SANDBOX_HEADER = "X-Triage-Sandbox";

export interface TargetError {
	atMs: number;
	route: string;
	message: string;
	configVersion: number;
}

export interface TargetStats {
	requests: number;
	errors5xx: number;
}

export type TargetRollback =
	| { status: "rolled_back"; fromVersion: number; toVersion: number; atMs: number }
	| { status: "nothing_to_roll_back"; activeVersion: number };

/** The checkout API's RPC surface, as Triage reaches it through the TARGET service binding. */
export interface TargetApi {
	fetch(request: Request): Promise<Response>;
	deploy(sandbox: string, version: number): Promise<{ version: number; atMs: number }>;
	/** Keyed, so a retried Workflow step rolls back once. */
	rollback(sandbox: string, key: string): Promise<TargetRollback>;
	recentErrors(sandbox: string, sinceMs: number): Promise<TargetError[]>;
	stats(sandbox: string, sinceMs: number): Promise<TargetStats>;
}

const SKUS = ["sku-tee", "sku-mug", "sku-cap", "sku-pin"] as const;

export function priceRequest(sandbox: string, i: number): Request {
	const url = `https://checkout.internal/price?sku=${SKUS[i % SKUS.length]}&qty=${(i % 3) + 1}`;
	return new Request(url, { headers: { [SANDBOX_HEADER]: sandbox } });
}
