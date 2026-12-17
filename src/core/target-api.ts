export const TARGET_SERVICE = "checkout-api";
/** The Free plan allows 32 service-binding calls per request: a burst plus the deploy or stats call stays under it. */
export const TARGET_BURST_SIZE = 20;
export const BROKEN_CONFIG_VERSION = 2;
/** The headers every checkout API response carries, so a caller can match it to the record Triage shows. */
export const TARGET_HEADERS = { requestId: "x-request-id", configVersion: "x-config-version", workerVersion: "x-worker-version" } as const;
/** A sandbox's capability token: 128 random bits as hex. Knowing it is the permission; it stands in for the sandbox id. */
export const CAPABILITY_TOKEN = /^[0-9a-f]{32}$/;

/** The capability URL a visitor calls from their own browser to see their checkout API answer, read-only. */
export function capabilityUrl(origin: string, token: string): string {
	return `${origin.replace(/\/+$/, "")}/p/${token}/price?sku=sku-tee&qty=1`;
}

export interface TargetError {
	atMs: number;
	route: string;
	message: string;
	configVersion: number;
}

export type RequestSource = "triage" | "public";

/** One request the checkout API served, as it recorded it. */
export interface TargetRequest {
	requestId: string;
	atMs: number;
	route: string;
	status: number;
	latencyMs: number;
	configVersion: number | null;
	source: RequestSource;
	error: string | null;
	stack: string | null;
	/** The id of the checkout API's deployed Worker version that served it. */
	workerVersion: string | null;
}

export interface TargetStats {
	requests: number;
	errors5xx: number;
}

export type TargetDeploy = { status: "deployed"; version: number; atMs: number } | { status: "superseded" };

export type TargetRollback =
	| { status: "rolled_back"; fromVersion: number; toVersion: number; atMs: number }
	| { status: "nothing_to_roll_back"; activeVersion: number }
	| { status: "superseded" };

export type TargetCachePoison = { status: "poisoned"; poisonedRows: number; atMs: number } | { status: "superseded" };

export type TargetCachePurge = { status: "purged"; clearedRows: number; atMs: number } | { status: "superseded" };

export type TargetReset = { status: "reset"; version: number; clearedCacheRows: number; atMs: number } | { status: "superseded" };

/** The checkout API's RPC surface, as Triage reaches it through the TARGET service binding. */
export interface TargetApi {
	/** Serves one request for a sandbox. Triage's own calls come here; the public `fetch` takes only token URLs. */
	handle(sandbox: string, request: Request): Promise<Response>;
	deploy(sandbox: string, version: number, fence: number): Promise<TargetDeploy>;
	/** Keyed, so a retried Workflow step rolls back once. */
	rollback(sandbox: string, key: string, fence: number): Promise<TargetRollback>;
	/** Writes corrupt entries into the sandbox's materialized price cache under the monotonic fence. */
	poisonCache(sandbox: string, fence: number): Promise<TargetCachePoison>;
	/** Irreversibly purges the sandbox's price cache; keyed so a retried Workflow step purges once. */
	purgeCache(sandbox: string, key: string, fence: number): Promise<TargetCachePurge>;
	/** Atomically restores config v1 and clears the price cache under one fence. */
	reset(sandbox: string, fence: number): Promise<TargetReset>;
	recentErrors(sandbox: string, sinceMs: number): Promise<TargetError[]>;
	stats(sandbox: string, sinceMs: number): Promise<TargetStats>;
	recentRequests(sandbox: string, sinceMs: number): Promise<TargetRequest[]>;
	/** The sandbox's capability token, made on first ask. */
	capabilityToken(sandbox: string): Promise<string>;
}

export const TARGET_SKUS = ["sku-tee", "sku-mug", "sku-cap", "sku-pin"] as const;

export function priceRequest(i: number): Request {
	return new Request(`https://checkout.internal/price?sku=${TARGET_SKUS[i % TARGET_SKUS.length]}&qty=${(i % 3) + 1}`);
}
