import { checkPricePayload } from "./invariants";
import { buildSeed, type Document, type FailureType, type SimulatedFailureType } from "./seed";
import { TARGET_SERVICE, type TargetError, type TargetRequest } from "./target-api";

export type RealFailureType = Exclude<FailureType, SimulatedFailureType>;

export const REAL_FAILURE_TYPES: readonly RealFailureType[] = ["bad_config_deploy", "corrupted_price_cache", "upstream_discounts_outage", "silent_pricing_bug"];

export function isRealFailureType(value: unknown): value is RealFailureType {
	return typeof value === "string" && REAL_FAILURE_TYPES.some((f) => f === value);
}

export const REAL_FAILURE_LABELS: Record<RealFailureType, string> = {
	bad_config_deploy: "bad config deploy on the checkout API",
	corrupted_price_cache: "corrupted pricing cache on the checkout API",
	upstream_discounts_outage: "upstream discounts outage cascading into the checkout API",
	silent_pricing_bug: "silent pricing bug (200 OK with bad totals) on the checkout API",
};

const REAL_RUNBOOKS: readonly Omit<Document, "kind" | "createdAtMs">[] = [
	{
		id: "rb-bad-config-deploy",
		failureType: "bad_config_deploy",
		title: "Bad config deploy: pricing throws after a config push",
		body:
			"Symptoms: right after a config version is deployed, the checkout API answers 500 on every price request, and its error log shows a TypeError " +
			"such as 'discount.toFixed is not a function' tagged with the new config version. The code did not change; a field changed type, " +
			"for example a discount stored as the string '15%' where the pricing code expects a number. " +
			"Mitigate by rolling back the config to the previous version, then confirm the 5xx rate returns to zero with a fresh burst of requests. " +
			"Fix forward by validating config fields at deploy time, not at request time.",
	},
	{
		id: "rb-corrupted-price-cache",
		failureType: "corrupted_price_cache",
		title: "Corrupted price cache: deserialization fails on every price lookup",
		body:
			"Symptoms: the checkout API answers 500 on GET /price even though the active pricing config is still v1, and its error log shows a SyntaxError " +
			"reading a cached SKU entry such as 'corrupt price_cache entry for sku-...'. A writer persisted malformed JSON into the materialized price_cache table; " +
			"rolling back the pricing config does not clear poisoned cache rows. " +
			"Mitigate by purging the checkout API's materialized price cache (purge_price_cache) so subsequent requests recompute cold from the base pricing config, " +
			"then confirm the 5xx rate returns to zero with a fresh burst of requests. Purging the cache is irreversible and requires human approval.",
	},
	{
		id: "rb-upstream-discounts-outage",
		failureType: "upstream_discounts_outage",
		title: "Upstream discounts outage: checkout returns 502 cascading from discounts dependency",
		body:
			"Symptoms: the checkout API answers 502 Bad Gateway on GET /price while active config is still v1 and price_cache is healthy, and its error log shows " +
			"'UpstreamError: upstream discounts returned 503 (upstream discounts store unavailable)'. The fault is inside the upstream discounts Worker called over " +
			"the DISCOUNTS service binding, not in Checkout's own pricing config or cache; rolling back Checkout's config (rollback_config) or purging its cache will not stop the 502s. " +
			"Mitigate by opening Checkout's discounts circuit breaker (enable_discounts_circuit_breaker) so GET /price skips the failing upstream and serves static fallback pricing " +
			"(200 OK with fallback: true and x-pricing-mode: fallback), then confirm the 5xx rate returns to zero with a fresh burst of requests.",
	},
	{
		id: "rb-silent-pricing-bug",
		failureType: "silent_pricing_bug",
		title: "Silent pricing bug: HTTP 200 payload violates pricing invariants with negative totals",
		body:
			"Symptoms: right after a pricing config version is deployed, the checkout API still answers HTTP 200 OK on every GET /price request with zero 5xx errors, " +
			"but payload invariant verification logs 'GET /price failed: InvariantError: HTTP 200 payload violated pricing invariants [discount_out_of_range, total_negative]' " +
			"(for example subtotal=24.00, discount=125.00%, total=-6.00, tagged with the new config version). The endpoint does not throw an exception; a pushed promo discount " +
			"exceeds 100%, producing silent value failures invisible to 5xx-only monitors. " +
			"Mitigate by rolling back the pricing config to the previous version (rollback_config), then confirm that fresh GET /price responses return 200 OK " +
			"and satisfy all pricing invariants (finite amounts, 0 <= discount <= 100%, 0 <= total <= subtotal).",
	},
];

export function buildCorpus(): Document[] {
	const seed = buildSeed();
	const newest = Math.max(...seed.map((d) => d.createdAtMs));
	return [...seed, ...REAL_RUNBOOKS.map((rb, i) => ({ ...rb, kind: "runbook" as const, createdAtMs: newest + i + 1 }))];
}

export function errorLines(errors: readonly TargetError[], idPrefix: string, failureType: RealFailureType = "bad_config_deploy"): Document[] {
	return errors.map((error, i) => ({
		id: `${idPrefix}${String(i + 1).padStart(2, "0")}`,
		kind: "log",
		failureType,
		title: `${TARGET_SERVICE} ERROR`,
		body: `${new Date(error.atMs).toISOString()} ERROR ${error.route} failed: ${error.message} (config v${error.configVersion})`,
		createdAtMs: error.atMs,
	}));
}

export function requestLines(requests: readonly TargetRequest[], idPrefix: string, failureType: FailureType | null = "bad_config_deploy"): Document[] {
	return [...requests].sort((a, b) => a.atMs - b.atMs).map((request) => {
		const invariant = request.route === "GET /price" && request.status >= 200 && request.status < 300 && request.responseBody !== undefined ? checkPricePayload(request.responseBody) : null;
		const invariantFailed = invariant !== null && !invariant.ok;
		const level = request.status >= 500 || invariantFailed ? "ERROR" : request.status >= 400 ? "WARN" : "INFO";
		const config = request.configVersion === null ? "" : ` (config v${request.configVersion})`;
		const detail = invariantFailed ? ` ${invariant.summary}` : "";
		return {
			id: `${idPrefix}${String(request.atMs).padStart(15, "0")}-${request.requestId}`,
			kind: "log",
			failureType: request.status >= 500 || invariantFailed ? failureType : null,
			title: `${TARGET_SERVICE} ${level}`,
			body: `${new Date(request.atMs).toISOString()} ${level} ${request.route} ${request.status}${detail}${config}`,
			createdAtMs: request.atMs,
		};
	});
}
