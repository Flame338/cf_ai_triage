export const KINDS = ["runbook", "postmortem", "log"] as const;
export type Kind = (typeof KINDS)[number];

export const SIMULATED_FAILURE_TYPES = ["db_pool_exhaustion", "upstream_502_cascade", "oom_memory_leak"] as const;
export type SimulatedFailureType = (typeof SIMULATED_FAILURE_TYPES)[number];
export const FAILURE_TYPES = [...SIMULATED_FAILURE_TYPES, "bad_config_deploy", "corrupted_price_cache", "upstream_discounts_outage", "silent_pricing_bug"] as const;
export type FailureType = (typeof FAILURE_TYPES)[number];

export interface Document {
	id: string;
	kind: Kind;
	failureType: FailureType | null;
	title: string;
	body: string;
	createdAtMs: number;
}

const MASK64 = 0xffffffffffffffffn;
const MULT = 6364136223846793005n;

export class Pcg32 {
	private state = 0n;
	private inc: bigint;

	constructor(initState: bigint, initSeq: bigint) {
		this.inc = ((initSeq << 1n) | 1n) & MASK64;
		this.nextU32();
		this.state = (this.state + initState) & MASK64;
		this.nextU32();
	}

	nextU32(): number {
		const oldstate = this.state;
		this.state = (oldstate * MULT + this.inc) & MASK64;
		const xorshifted = Number(((oldstate >> 18n) ^ oldstate) >> 27n) >>> 0;
		const rot = Number(oldstate >> 59n) >>> 0;
		return ((xorshifted >>> rot) | (xorshifted << (-rot & 31))) >>> 0;
	}

	nextBound(bound: number): number {
		const threshold = (-bound >>> 0) % bound;
		while (true) {
			const r = this.nextU32();
			if (r >= threshold) return r % bound;
		}
	}

	intInclusive(min: number, max: number): number {
		return min + this.nextBound(max - min + 1);
	}

	pick<T>(items: readonly T[]): T {
		return items[this.nextBound(items.length)];
	}
}

const SEED_STATE = 0x7269616765n;
const SEED_SEQUENCE = 54n;
const EPOCH = Date.parse("2026-09-01T00:00:00Z");
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const FIRST_WINDOW_DAY = 70;
const WINDOW_SPACING_DAYS = 3;
const WINDOW_START_HOUR = 14;
const POSTMORTEM_COUNT = 20;
const LOG_COUNT = 250;
const HEALTHY_LOG_PERCENT = 12;

const RUNBOOKS: readonly Omit<Document, "kind" | "createdAtMs">[] = [
	{
		id: "rb-db-pool-exhaustion",
		failureType: "db_pool_exhaustion",
		title: "Database connection pool exhausted",
		body:
			"Symptoms: requests fail with 'timeout acquiring connection from pool' or 'remaining connection slots are reserved', " +
			"p99 latency climbs while database CPU stays low, and pool metrics show active connections pinned at max with a growing wait queue. " +
			"Check pg_stat_activity for sessions 'idle in transaction' and group them by application_name and query. " +
			"Long-held connections usually come from a transaction left open around a network call or a missing release on an error path. " +
			"Mitigate by terminating idle-in-transaction sessions older than 60 seconds, setting idle_in_transaction_session_timeout, " +
			"and shedding load on the endpoints holding connections longest. Do not raise pool size above max_connections divided by replica count.",
	},
	{
		id: "rb-db-pgbouncer-saturation",
		failureType: "db_pool_exhaustion",
		title: "PgBouncer saturated: clients waiting for server connections",
		body:
			"Symptoms: SHOW POOLS reports cl_waiting above zero and maxwait rising, and application logs show connection acquire timeouts. " +
			"Confirm whether the database or PgBouncer is the limit: compare sv_active against default_pool_size and the database's max_connections. " +
			"Transaction pooling breaks session state such as prepared statements and advisory locks; check for a recent deploy that started using them. " +
			"Mitigate by raising default_pool_size only if the database has spare connections, otherwise reduce worker concurrency in the noisiest service.",
	},
	{
		id: "rb-upstream-502-cascade",
		failureType: "upstream_502_cascade",
		title: "Upstream 502 and timeout cascade",
		body:
			"Symptoms: the edge returns 502 Bad Gateway and 504 Gateway Timeout, upstream response time rises before the errors, " +
			"and callers retry so request volume to the failing service doubles or triples. " +
			"Find the first service whose latency rose: the cascade starts at the deepest dependency, not at the edge. " +
			"Mitigate by enabling the circuit breaker on the failing dependency, cutting retries to one with jittered backoff, " +
			"and serving stale cached responses where the route allows it. Lower client timeouts below the upstream timeout so callers give up before the proxy does.",
	},
	{
		id: "rb-upstream-retry-storm",
		failureType: "upstream_502_cascade",
		title: "Retry storm amplifying an upstream outage",
		body:
			"Symptoms: request rate to a dependency is several times normal while user traffic is flat, and most requests carry a retry header or attempt count above one. " +
			"Each layer that retries three times multiplies load: three layers turn one request into 27. " +
			"Mitigate by setting a retry budget of 10 percent per client, honoring Retry-After on 503 responses, and rejecting work at the edge with 429 until the dependency recovers.",
	},
	{
		id: "rb-oom-killed-pods",
		failureType: "oom_memory_leak",
		title: "Containers OOMKilled and restarting",
		body:
			"Symptoms: pods restart with reason OOMKilled and exit code 137, kernel logs show 'Out of memory: Killed process', " +
			"and memory climbs steadily between restarts rather than spiking. " +
			"A sawtooth memory graph that resets on restart is a leak; a sudden spike is an oversized request or batch. " +
			"Capture a heap snapshot from a pod before it reaches the limit and compare it with one from a fresh pod. " +
			"Mitigate by rolling back the last deploy if the slope started with it, or by lowering concurrency per pod and adding replicas while the leak is found.",
	},
	{
		id: "rb-heap-leak-diagnosis",
		failureType: "oom_memory_leak",
		title: "Diagnosing a heap memory leak",
		body:
			"Symptoms: heap used grows with request count, garbage collection pauses lengthen, and GC runs reclaim less each cycle. " +
			"Common causes are unbounded in-process caches, event listeners added per request and never removed, and buffers retained by closures. " +
			"Take two heap snapshots several minutes apart under load and sort by retained size delta. " +
			"Cap every cache with a size limit and eviction, and add a memory alarm at 80 percent of the container limit.",
	},
	{
		id: "rb-incident-triage",
		failureType: null,
		title: "First 15 minutes of incident triage",
		body:
			"Declare the incident and name an incident commander before debugging. Record the start time, the user-visible symptom and the error rate. " +
			"Check what changed in the last two hours: deploys, config flags, traffic shifts and dependency status pages. " +
			"Pick the mitigation that is fastest to reverse, usually a rollback or a flag flip, before looking for root cause. " +
			"Post an update every 30 minutes even when nothing has changed.",
	},
	{
		id: "rb-deploy-rollback",
		failureType: null,
		title: "Rolling back a bad deploy",
		body:
			"Roll back when errors or latency moved within 15 minutes of a deploy and nothing else changed. " +
			"Redeploy the previous release artifact rather than reverting the commit and rebuilding, so the rollback ships the exact bytes that were healthy. " +
			"Database migrations that dropped or renamed columns cannot be rolled back by redeploying; check the migration log first. " +
			"After the rollback, confirm the error rate returns to baseline before closing the incident.",
	},
];

interface FailureFacts {
	label: string;
	services: readonly string[];
	triggers: readonly string[];
	rootCauses: readonly string[];
	fixes: readonly string[];
	actionItems: readonly string[];
	logLines: readonly ((rng: Pcg32, service: string) => [level: string, message: string])[];
}

export const FAILURES: Record<SimulatedFailureType, FailureFacts> = {
	db_pool_exhaustion: {
		label: "database connection pool exhaustion",
		services: ["orders-api", "billing-worker", "accounts-api", "inventory-api"],
		triggers: [
			"a nightly reconciliation job started during peak traffic",
			"a deploy wrapped an HTTP call to the payment provider inside a database transaction",
			"a slow query plan after an autovacuum skipped a large table",
			"a traffic spike from a marketing email doubled checkout requests",
		],
		rootCauses: [
			"connections were held across a network call, so each slow upstream response pinned a pool slot",
			"an error path returned before releasing the connection, leaking one slot per failed request",
			"pool size was raised on every replica without checking max_connections, so the database refused new sessions",
			"sessions were left idle in transaction because a retry wrapper swallowed the rollback",
		],
		fixes: [
			"terminated idle-in-transaction sessions and rolled back the deploy",
			"paused the reconciliation job and drained the pool wait queue",
			"set idle_in_transaction_session_timeout to 60 seconds and restarted the affected replicas",
		],
		actionItems: [
			"Alert on pool wait queue length, not only on active connections.",
			"Move external calls out of database transactions.",
			"Add a lint that flags connection acquisition without a finally release.",
			"Schedule batch jobs outside peak hours.",
		],
		logLines: [
			(r, s) => ["ERROR", `${s}: timeout acquiring connection from pool after ${r.intInclusive(5, 30)}000ms (active=${r.pick([20, 32, 50])}, idle=0, waiting=${r.intInclusive(40, 400)})`],
			() => ["ERROR", `FATAL: remaining connection slots are reserved for non-replication superuser connections`],
			(r, s) => ["WARN", `${s}: connection pool saturated, ${r.intInclusive(60, 99)}% of requests waited more than 1s for a connection`],
			(r) => ["WARN", `pgbouncer: pool orders_db/app cl_waiting=${r.intInclusive(10, 300)} sv_active=${r.pick([20, 32, 50])} maxwait=${r.intInclusive(3, 45)}s`],
			(r, s) => ["ERROR", `${s}: GET /v1/orders failed: could not obtain database connection within ${r.intInclusive(5, 30)}s`],
			(r) => ["INFO", `pg_stat_activity: ${r.intInclusive(15, 48)} sessions idle in transaction, oldest ${r.intInclusive(90, 900)}s, application_name=billing-worker`],
		],
	},
	upstream_502_cascade: {
		label: "upstream 502 and timeout cascade",
		services: ["edge-gateway", "checkout-api", "search-api", "recommendations-svc"],
		triggers: [
			"the recommendations service slowed down after a cache cluster failover",
			"a third-party tax API started answering in 20 seconds instead of 200 milliseconds",
			"a TLS certificate rotation on an internal load balancer reset long-lived connections",
			"a regional network partition dropped packets between two availability zones",
		],
		rootCauses: [
			"three layers each retried three times without backoff, multiplying load on the slow dependency by 27",
			"client timeouts were longer than the proxy timeout, so the proxy returned 504 while clients kept waiting and retrying",
			"no circuit breaker guarded the dependency, so every request waited for the full timeout",
			"the connection pool to the upstream was shared across routes, so one slow route starved the healthy ones",
		],
		fixes: [
			"opened the circuit breaker on the slow dependency and served cached responses",
			"cut retries to one with jittered backoff and shed load at the edge with 429 responses",
			"drained traffic away from the partitioned zone",
		],
		actionItems: [
			"Set a retry budget per client and honor Retry-After.",
			"Order timeouts so each caller gives up before the layer below it.",
			"Add circuit breakers to every synchronous cross-service call.",
			"Give each upstream route its own connection pool.",
		],
		logLines: [
			(r, s) => ["ERROR", `${s}: upstream recommendations-svc returned 502 Bad Gateway after ${r.intInclusive(1, 9)}${r.intInclusive(100, 999)}ms`],
			(r) => ["ERROR", `edge-gateway: 504 Gateway Timeout upstream_response_time=${r.intInclusive(30, 60)}.000 route=/checkout`],
			(r, s) => ["WARN", `${s}: retry ${r.intInclusive(2, 3)}/3 for POST /v1/tax/quote after upstream timeout`],
			(r, s) => ["WARN", `${s}: circuit breaker for tax-api is half-open, ${r.intInclusive(30, 90)}% of probe requests failed`],
			(r) => ["ERROR", `nginx: upstream prematurely closed connection while reading response header from upstream, client: 10.0.${r.intInclusive(0, 15)}.${r.intInclusive(2, 250)}`],
			(r, s) => ["ERROR", `${s}: context deadline exceeded calling search-api (timeout=${r.pick([2, 5, 10])}s, attempt=${r.intInclusive(1, 3)})`],
		],
	},
	oom_memory_leak: {
		label: "out-of-memory from a memory leak",
		services: ["image-resizer", "report-builder", "session-svc", "notifications-worker"],
		triggers: [
			"a release added a per-tenant template cache with no size limit",
			"a new event listener was registered on every websocket connection and never removed",
			"a customer exported a report ten times larger than any before",
			"a dependency upgrade changed buffer pooling and retained response bodies",
		],
		rootCauses: [
			"an unbounded in-process cache grew with every distinct key until the container hit its memory limit",
			"listeners added per request kept closures and their buffers reachable after the request ended",
			"the whole export was buffered in memory instead of streamed to object storage",
			"heap limits were set above the container limit, so the kernel killed the process before garbage collection ran",
		],
		fixes: [
			"rolled back the release and raised replica count while the leak was found",
			"capped the cache with LRU eviction and restarted the pods",
			"switched the export path to streaming and lowered per-pod concurrency",
		],
		actionItems: [
			"Alert at 80 percent of the container memory limit.",
			"Require a size bound on every in-process cache in code review.",
			"Capture a heap snapshot automatically before the OOM killer fires.",
			"Set the runtime heap limit below the container limit.",
		],
		logLines: [
			(r, s) => ["ERROR", `kubelet: container ${s} in pod ${s}-${r.intInclusive(100, 999)}x terminated, reason OOMKilled, exit code 137`],
			(r) => ["ERROR", `kernel: Out of memory: Killed process ${r.intInclusive(1000, 65000)} (node) total-vm:${r.intInclusive(2, 4)}${r.intInclusive(100000, 999999)}kB anon-rss:${r.intInclusive(1, 2)}${r.intInclusive(100000, 999999)}kB`],
			(r, s) => ["WARN", `${s}: heap used ${r.intInclusive(1500, 1990)}MB of 2048MB after GC, reclaimed only ${r.intInclusive(1, 40)}MB`],
			(r, s) => ["WARN", `${s}: GC pause ${r.intInclusive(300, 2400)}ms (mark-compact), heap grew ${r.intInclusive(20, 120)}MB in the last 5 minutes`],
			() => ["ERROR", `FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory`],
			(r, s) => ["WARN", `${s}: back-off restarting failed container, restart count ${r.intInclusive(3, 40)}`],
		],
	},
};

export const HEALTHY_LINES: readonly ((rng: Pcg32) => [service: string, message: string])[] = [
	(r) => ["orders-api", `GET /v1/orders 200 ${r.intInclusive(8, 60)}ms`],
	(r) => ["checkout-api", `POST /v1/checkout 201 ${r.intInclusive(40, 180)}ms`],
	(r) => ["edge-gateway", `health check passed, ${r.intInclusive(12, 24)} upstreams healthy`],
	(r) => ["session-svc", `refreshed ${r.intInclusive(100, 900)} sessions in ${r.intInclusive(5, 40)}ms`],
];

export function buildSeed(): Document[] {
	const rng = new Pcg32(SEED_STATE, SEED_SEQUENCE);
	const docs: Document[] = RUNBOOKS.map((rb, i) => ({ ...rb, kind: "runbook", createdAtMs: EPOCH - (RUNBOOKS.length - i) * DAY }));

	for (let i = 1; i <= POSTMORTEM_COUNT; i++) {
		const failureType = SIMULATED_FAILURE_TYPES[(i - 1) % SIMULATED_FAILURE_TYPES.length];
		const f = FAILURES[failureType];
		const service = rng.pick(f.services);
		const createdAtMs = EPOCH + (i * 4 + rng.intInclusive(0, 3)) * DAY;
		const minutes = rng.intInclusive(14, 190);
		const errorRate = rng.intInclusive(3, 64);
		const id = `pm-${String(i).padStart(3, "0")}`;
		const date = new Date(createdAtMs).toISOString().slice(0, 10);
		docs.push({
			id,
			kind: "postmortem",
			failureType,
			title: `${date} ${service}: ${f.label}`,
			body:
				`Impact: ${service} served errors to ${errorRate}% of requests for ${minutes} minutes. ` +
				`Trigger: ${rng.pick(f.triggers)}. ` +
				`Root cause: ${rng.pick(f.rootCauses)}. ` +
				`Detection: ${rng.pick(["a paging alert on error rate", "a customer support ticket", "a synthetic check", "a latency SLO burn alert"])} ` +
				`${rng.intInclusive(2, 25)} minutes after onset. ` +
				`Mitigation: ${rng.pick(f.fixes)}. ` +
				`Action items: ${rng.pick(f.actionItems)} ${rng.pick(f.actionItems)}`,
			createdAtMs,
		});
	}

	const incidentWindowStart = (failureIndex: number) => EPOCH + (FIRST_WINDOW_DAY + failureIndex * WINDOW_SPACING_DAYS) * DAY + WINDOW_START_HOUR * HOUR;
	for (let i = 1; i <= LOG_COUNT; i++) {
		const id = `log-${String(i).padStart(4, "0")}`;
		let service: string, level: string, message: string, failureType: FailureType | null, createdAtMs: number;
		if (rng.nextBound(100) < HEALTHY_LOG_PERCENT) {
			failureType = null;
			[service, message] = rng.pick(HEALTHY_LINES)(rng);
			level = "INFO";
			createdAtMs = incidentWindowStart(rng.nextBound(SIMULATED_FAILURE_TYPES.length)) + rng.nextBound(HOUR);
		} else {
			failureType = SIMULATED_FAILURE_TYPES[rng.nextBound(SIMULATED_FAILURE_TYPES.length)];
			const f = FAILURES[failureType];
			service = rng.pick(f.services);
			[level, message] = rng.pick(f.logLines)(rng, service);
			createdAtMs = incidentWindowStart(SIMULATED_FAILURE_TYPES.indexOf(failureType)) + rng.nextBound(HOUR);
		}
		const ts = new Date(createdAtMs).toISOString();
		docs.push({ id, kind: "log", failureType, title: `${service} ${level}`, body: `${ts} ${level} ${message}`, createdAtMs });
	}
	return docs;
}
