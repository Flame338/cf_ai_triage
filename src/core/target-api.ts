export const TARGET_SERVICE = "checkout-api";
export const UPSTREAM_SERVICE = "discounts";
/** The Free plan allows 32 service-binding calls per request: runBurst takes 1 hop to Target and at most 20 hops to Discounts. */
export const TARGET_BURST_SIZE = 20;
export const BROKEN_CONFIG_VERSION = 2;
export const SEMANTIC_BUG_CONFIG_VERSION = 3;
export const TARGET_HEADERS = {
	requestId: "x-request-id",
	configVersion: "x-config-version",
	workerVersion: "x-worker-version",
	pricingMode: "x-pricing-mode",
} as const;
export const CAPABILITY_TOKEN = /^[0-9a-f]{32}$/;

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

export type PricingMode = "live" | "fallback";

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
	workerVersion: string | null;
	upstreamService?: string | null;
	upstreamStatus?: number | null;
	upstreamLatencyMs?: number | null;
	pricingMode?: PricingMode | null;
	/** Raw JSON response body recorded for `GET /price` 2xx answers so Triage can verify payload invariants independently. */
	responseBody?: string | null;
}

export type UpstreamDiscountQuote =
	| { ok: true; service: string; status: 200; discount: number; latencyMs: number }
	| { ok: false; service: string; status: number; error: string; latencyMs: number };

export type UpstreamBreak = { status: "broken"; atMs: number } | { status: "superseded" };

export type UpstreamReset = { status: "reset"; atMs: number } | { status: "superseded" };

export interface UpstreamHealth {
	service: string;
	status: "healthy" | "outage";
}

export interface DiscountsApi {
	quote(sandbox: string, sku: string): Promise<UpstreamDiscountQuote>;
	break(sandbox: string, fence: number): Promise<UpstreamBreak>;
	reset(sandbox: string, fence: number): Promise<UpstreamReset>;
	health(sandbox: string): Promise<UpstreamHealth>;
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

export type TargetUpstreamBreak = { status: "broken"; atMs: number } | { status: "superseded" };

export type TargetCircuitBreaker = { status: "opened"; mode: "fallback"; atMs: number } | { status: "superseded" };

export type TargetReset = { status: "reset"; version: number; clearedCacheRows: number; atMs: number } | { status: "superseded" };

export interface TargetDeploySnapshot {
	version: number;
	config: string;
}

export interface TargetStateSnapshot {
	activeDeploy: TargetDeploySnapshot;
	rollbackDeploy: TargetDeploySnapshot | null;
	cacheRows: number;
	corruptCacheRows: number;
	circuitBreakerOpen: boolean;
}

export interface TargetApi {
	handle(sandbox: string, request: Request): Promise<Response>;
	/** Runs a burst of price requests inside Target so Triage -> Target -> Discounts stays inside the 32-invocation cap. */
	runBurst(sandbox: string, count: number): Promise<void>;
	deploy(sandbox: string, version: number, fence: number): Promise<TargetDeploy>;
	/** Keyed, so a retried Workflow step rolls back once. */
	rollback(sandbox: string, key: string, fence: number): Promise<TargetRollback>;
	poisonCache(sandbox: string, fence: number): Promise<TargetCachePoison>;
	/** Irreversibly purges the sandbox's price cache; keyed so a retried Workflow step purges once. */
	purgeCache(sandbox: string, key: string, fence: number): Promise<TargetCachePurge>;
	/** Closes Checkout's circuit breaker and breaks the upstream discounts Worker under one monotonic fence. */
	breakUpstream(sandbox: string, fence: number): Promise<TargetUpstreamBreak>;
	/** Opens Checkout's discounts circuit breaker to serve static fallback pricing; keyed so retries run once. */
	enableCircuitBreaker(sandbox: string, key: string, fence: number): Promise<TargetCircuitBreaker>;
	reset(sandbox: string, fence: number): Promise<TargetReset>;
	recentErrors(sandbox: string, sinceMs: number): Promise<TargetError[]>;
	stats(sandbox: string, sinceMs: number): Promise<TargetStats>;
	recentRequests(sandbox: string, sinceMs: number): Promise<TargetRequest[]>;
	capabilityToken(sandbox: string): Promise<string>;
	inspectState(sandbox: string): Promise<TargetStateSnapshot>;
}

export const TARGET_SKUS = ["sku-tee", "sku-mug", "sku-cap", "sku-pin"] as const;

export function priceRequest(i: number): Request {
	return new Request(`https://checkout.internal/price?sku=${TARGET_SKUS[i % TARGET_SKUS.length]}&qty=${(i % 3) + 1}`);
}
