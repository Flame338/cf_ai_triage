import type { ActionId } from "./actions";
import type { LogLine } from "./chaos";
import type { RealFailureType } from "./real-target";
import { FAILURE_TYPES, Pcg32, type FailureType } from "./seed";
import { templateSet, type KnownErrorTemplates } from "./templates";

export type CaseCategory = "clean" | "dropout" | "noisy" | "mixed" | "unknown";

export interface EvalCase {
	id: string;
	category: CaseCategory;
	failureType: FailureType | null;
	expectedAction: ActionId | null;
	expectedRunbookId: string | null;
	expectKedbHit: boolean;
	lines: LogLine[];
}

type LineFactory = (rng: Pcg32) => [service: string, message: string];

interface FailureCaseSpec {
	actionId: ActionId;
	runbookId: string;
	service: string;
	templates: readonly [LineFactory, LineFactory, LineFactory, LineFactory];
}

const ip = (r: Pcg32, subnet: number): string => `10.${subnet}.${r.intInclusive(1, 14)}.${r.intInclusive(10, 240)}`;
const reqId = (r: Pcg32): string => `req-${r.intInclusive(1000, 9999)}a${r.intInclusive(10, 99)}`;

const FAILURE_SPECS: Record<FailureType, FailureCaseSpec> = {
	db_pool_exhaustion: {
		actionId: "terminate_idle_transactions",
		runbookId: "rb-db-pool-exhaustion",
		service: "orders-api",
		templates: [
			(r) => ["orders-api", `orders-api: timeout acquiring connection from pool at ${ip(r, 0)}:5432 after ${r.intInclusive(5, 25)}000ms (active=32, idle=0, waiting=${r.intInclusive(40, 250)})`],
			(r) => ["orders-api", `FATAL: remaining connection slots are reserved for non-replication superuser connections ${reqId(r)}`],
			(r) => ["orders-api", `orders-api: session idle in transaction for ${r.intInclusive(70, 300)}s holding connection slot on db-primary-${r.intInclusive(1, 4)}`],
			(r) => ["orders-api", `pgbouncer: pool orders_db/app cl_waiting=${r.intInclusive(20, 180)} sv_active=32 maxwait=${r.intInclusive(4, 30)}s ${reqId(r)}`],
		],
	},
	upstream_502_cascade: {
		actionId: "enable_circuit_breaker",
		runbookId: "rb-upstream-502-cascade",
		service: "edge-gateway",
		templates: [
			(r) => ["edge-gateway", `edge-gateway: upstream recommendations-svc at ${ip(r, 1)}:8080 returned 502 Bad Gateway in ${r.intInclusive(1200, 8900)}ms ${reqId(r)}`],
			(r) => ["edge-gateway", `edge-gateway: 504 Gateway Timeout upstream_response_time=${r.intInclusive(30, 60)}.000s route=/checkout ${reqId(r)}`],
			(r) => ["edge-gateway", `edge-gateway: retry ${r.intInclusive(2, 3)}/3 calling tax-api after upstream timeout without circuit breaker in ${r.intInclusive(900, 4500)}ms`],
			(r) => ["edge-gateway", `nginx: upstream prematurely closed connection reading response header from ${ip(r, 1)}:8080 ${reqId(r)}`],
		],
	},
	oom_memory_leak: {
		actionId: "scale_out_lower_concurrency",
		runbookId: "rb-oom-killed-pods",
		service: "image-resizer",
		templates: [
			(r) => ["image-resizer", `kubelet: container image-resizer in pod image-resizer-${r.intInclusive(100, 999)}x terminated, reason OOMKilled, exit code 137`],
			(r) => ["image-resizer", `kernel: Out of memory: Killed process ${r.intInclusive(1200, 54000)} (node) anon-rss:${r.intInclusive(1500, 2000)}MB on host-node-${r.intInclusive(1, 9)}`],
			(r) => ["image-resizer", `image-resizer: Reached heap limit Allocation failed - JavaScript heap out of memory ${reqId(r)}`],
			(r) => ["image-resizer", `image-resizer: GC pause ${r.intInclusive(400, 1900)}ms mark-compact, heap used ${r.intInclusive(1700, 1980)}MB of 2048MB after gc-${r.intInclusive(10, 99)}`],
		],
	},
	bad_config_deploy: {
		actionId: "rollback_config",
		runbookId: "rb-bad-config-deploy",
		service: "checkout-api",
		templates: [
			(r) => ["checkout-api", `GET /price failed: TypeError: discount.toFixed is not a function (config v2) ${reqId(r)}`],
			(r) => ["checkout-api", `POST /checkout failed: TypeError string discount '15%' in pushed config v2 from ${ip(r, 2)}:443 in ${r.intInclusive(2, 18)}ms`],
			(r) => ["checkout-api", `GET /price returned 500 after config deploy v2: pricing expected number for discount ${reqId(r)}`],
			(r) => ["checkout-api", `checkout-api: config push validation TypeError validating deployed pricing v2 in ${r.intInclusive(3, 24)}ms ${reqId(r)}`],
		],
	},
	corrupted_price_cache: {
		actionId: "purge_price_cache",
		runbookId: "rb-corrupted-price-cache",
		service: "checkout-api",
		templates: [
			(r) => ["checkout-api", `GET /price failed: SyntaxError: corrupt price_cache entry for sku-item-${r.intInclusive(10, 99)}: invalid JSON at position ${r.intInclusive(12, 85)} (config v1)`],
			(r) => ["checkout-api", `checkout-api: materialized price_cache deserialization failed for sku-bundle-${r.intInclusive(10, 99)} in ${r.intInclusive(4, 29)}ms ${reqId(r)}`],
			(r) => ["checkout-api", `GET /price returned 500 reading poisoned price_cache row from ${ip(r, 3)}:6379 ${reqId(r)}`],
			(r) => ["checkout-api", `checkout-api: SyntaxError parsing cached SKU entry in price_cache table while config v1 healthy (${r.intInclusive(5, 35)}ms)`],
		],
	},
	upstream_discounts_outage: {
		actionId: "enable_discounts_circuit_breaker",
		runbookId: "rb-upstream-discounts-outage",
		service: "checkout-api",
		templates: [
			(r) => ["checkout-api", `GET /price failed: UpstreamError: upstream discounts returned 503 (upstream discounts store unavailable) in ${r.intInclusive(8, 60)}ms (config v1)`],
			(r) => ["checkout-api", `checkout-api: DISCOUNTS service binding returned 502 Bad Gateway from ${ip(r, 4)}:8787 in ${r.intInclusive(12, 95)}ms ${reqId(r)}`],
			(r) => ["checkout-api", `GET /price cascading 502: upstream discounts dependency unreachable after ${r.intInclusive(15, 110)}ms ${reqId(r)}`],
			(r) => ["checkout-api", `checkout-api: discounts circuit breaker closed while upstream discounts fails 503 (${r.intInclusive(6, 50)}ms)`],
		],
	},
	silent_pricing_bug: {
		actionId: "rollback_config",
		runbookId: "rb-silent-pricing-bug",
		service: "checkout-api",
		templates: [
			(r) => ["checkout-api", `GET /price failed: InvariantError: HTTP 200 payload violated pricing invariants [discount_out_of_range, total_negative] (subtotal=${r.intInclusive(18, 45)}.00, discount=125.00%, total=-${r.intInclusive(4, 12)}.00) (config v3)`],
			(r) => ["checkout-api", `checkout-api: silent pricing bug on GET /price 200 OK produced negative total=-${r.intInclusive(2, 15)}.00 for sku-promo-${r.intInclusive(10, 99)} ${reqId(r)}`],
			(r) => ["checkout-api", `GET /price invariant check failed: promo discount ${r.intInclusive(105, 150)}% exceeds 100% under config v3 in ${r.intInclusive(4, 22)}ms`],
			(r) => ["checkout-api", `checkout-api: pricing invariants violated on 200 OK payload from ${ip(r, 5)}:443 (config v3) ${reqId(r)}`],
		],
	},
};

const UNKNOWN_SPECS: readonly { id: string; service: string; templates: readonly LineFactory[] }[] = [
	{
		id: "unknown-billing-ledger",
		service: "billing-ledger",
		templates: [
			(r) => ["billing-ledger", `billing-ledger: double-entry checksum mismatch on journal-${r.intInclusive(10, 99)} posting-${r.intInclusive(100, 999)} at ${ip(r, 9)}:9000`],
			(r) => ["billing-ledger", `billing-ledger: immutable ledger hash failure on folio-${r.intInclusive(10, 99)} txn-${r.intInclusive(100, 999)}`],
			(r) => ["billing-ledger", `billing-ledger: settlement merkle proof diverged on epoch-${r.intInclusive(10, 99)} seq-${r.intInclusive(100, 999)} (${r.intInclusive(5, 45)}ms)`],
			(r) => ["billing-ledger", `billing-ledger: audit seal discrepancy on book-${r.intInclusive(10, 99)} entry-${r.intInclusive(100, 999)} at ${ip(r, 9)}:9000`],
		],
	},
	{
		id: "unknown-search-shard",
		service: "search-shard",
		templates: [
			(r) => ["search-shard", `search-shard: inverted index segment crc32 mismatch on shard-${r.intInclusive(1, 16)} doc-${r.intInclusive(100, 999)} at ${ip(r, 8)}:9200`],
			(r) => ["search-shard", `search-shard: LuceneFST dictionary truncated on shard-${r.intInclusive(1, 16)} seg-${r.intInclusive(100, 999)} (${r.intInclusive(8, 55)}ms)`],
			(r) => ["search-shard", `search-shard: vector HNSW graph adjacency checksum broken on shard-${r.intInclusive(1, 16)} node-${r.intInclusive(100, 999)}`],
			(r) => ["search-shard", `search-shard: postings delta decoding overflow on shard-${r.intInclusive(1, 16)} blk-${r.intInclusive(100, 999)} at ${ip(r, 8)}:9200`],
		],
	},
];

const DROPOUT_FAILURES: readonly FailureType[] = ["db_pool_exhaustion", "bad_config_deploy", "upstream_discounts_outage"];
const NOISY_FAILURES: readonly FailureType[] = ["upstream_502_cascade", "oom_memory_leak", "corrupted_price_cache"];
const MIXED_PAIRS: readonly [FailureType, RealFailureType | FailureType][] = [
	["db_pool_exhaustion", "upstream_502_cascade"],
	["bad_config_deploy", "corrupted_price_cache"],
];

const BASE_MS = Date.UTC(2026, 11, 18, 12, 0, 0);

function makeLine(id: string, failureType: FailureType | null, service: string, level: "ERROR" | "INFO", message: string, createdAtMs: number): LogLine {
	return { id, failureType, title: `${service} ${level}`, body: `${new Date(createdAtMs).toISOString()} ${level} ${message}`, createdAtMs };
}

function buildFailureLines(rng: Pcg32, caseId: string, failureType: FailureType, indices: readonly number[], baseMs: number): LogLine[] {
	const spec = FAILURE_SPECS[failureType];
	return indices.map((idx, pos) => {
		const [service, message] = spec.templates[idx](rng);
		return makeLine(`${caseId}-e${pos + 1}`, failureType, service, "ERROR", message, baseMs + pos * 2_000 + rng.intInclusive(0, 900));
	});
}

export function expectedActionFor(failureType: FailureType): ActionId {
	return FAILURE_SPECS[failureType].actionId;
}

export function buildEvalCases(seed = 0x4556414cn): EvalCase[] {
	const rng = new Pcg32(seed, 17n);
	const cases: EvalCase[] = [];
	let offset = 0;

	for (const ft of FAILURE_TYPES) {
		const id = `clean-${ft}`;
		const spec = FAILURE_SPECS[ft];
		cases.push({ id, category: "clean", failureType: ft, expectedAction: spec.actionId, expectedRunbookId: spec.runbookId, expectKedbHit: true, lines: buildFailureLines(rng, id, ft, [0, 1, 2, 3], BASE_MS + offset++ * 60_000) });
	}

	for (const ft of DROPOUT_FAILURES) {
		const id = `dropout-${ft}`;
		const spec = FAILURE_SPECS[ft];
		const pool = [0, 1, 2, 3];
		const first = pool.splice(rng.nextBound(pool.length), 1)[0];
		const second = pool.splice(rng.nextBound(pool.length), 1)[0];
		cases.push({ id, category: "dropout", failureType: ft, expectedAction: spec.actionId, expectedRunbookId: spec.runbookId, expectKedbHit: true, lines: buildFailureLines(rng, id, ft, [first, second].sort(), BASE_MS + offset++ * 60_000) });
	}

	for (const ft of NOISY_FAILURES) {
		const id = `noisy-${ft}`;
		const spec = FAILURE_SPECS[ft];
		const baseMs = BASE_MS + offset++ * 60_000;
		const lines = buildFailureLines(rng, id, ft, [0, 1, 2, 3], baseMs);
		for (let i = 0; i < 8; i++) {
			lines.push(makeLine(`${id}-i${i + 1}`, null, spec.service, "INFO", `request completed ok status=200 latency=${rng.intInclusive(5, 45)}ms ${reqId(rng)}`, baseMs + i * 1_100 + rng.intInclusive(100, 700)));
		}
		lines.sort((a, b) => a.createdAtMs - b.createdAtMs);
		cases.push({ id, category: "noisy", failureType: ft, expectedAction: spec.actionId, expectedRunbookId: spec.runbookId, expectKedbHit: true, lines });
	}

	for (const [a, b] of MIXED_PAIRS) {
		const id = `mixed-${a}-${b}`;
		const baseMs = BASE_MS + offset++ * 60_000;
		const lines = [
			...buildFailureLines(rng, `${id}-a`, a, [0, 1], baseMs),
			...buildFailureLines(rng, `${id}-b`, b, [0, 1], baseMs + 5_000),
		].map((line) => ({ ...line, failureType: null }));
		cases.push({ id, category: "mixed", failureType: null, expectedAction: null, expectedRunbookId: null, expectKedbHit: false, lines });
	}

	for (const spec of UNKNOWN_SPECS) {
		const baseMs = BASE_MS + offset++ * 60_000;
		const lines = spec.templates.map((factory, idx) => {
			const [service, message] = factory(rng);
			return makeLine(`${spec.id}-e${idx + 1}`, null, service, "ERROR", message, baseMs + idx * 2_000);
		});
		cases.push({ id: spec.id, category: "unknown", failureType: null, expectedAction: null, expectedRunbookId: null, expectKedbHit: false, lines });
	}

	return cases;
}

export function buildBaselineKedb(cases: readonly EvalCase[]): Array<KnownErrorTemplates & { actionId: ActionId }> {
	const entries: Array<KnownErrorTemplates & { actionId: ActionId }> = [];
	for (const c of cases) {
		if (c.category !== "clean" || c.failureType === null || c.expectedAction === null) continue;
		entries.push({ id: `ke-${c.failureType}`, templates: templateSet(c.lines.map((l) => l.body)), actionId: c.expectedAction });
	}
	return entries;
}
