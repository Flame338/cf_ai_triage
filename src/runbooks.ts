// Sample runbooks the RunbookIndex Durable Object indexes at start-up.

export interface Runbook {
	id: string;
	title: string;
	body: string;
}

export const SAMPLE_RUNBOOKS: readonly Runbook[] = [
	{
		id: "rb-worker-cpu-limit",
		title: "Worker exceeds CPU time limit (Error 1102)",
		body:
			"Symptoms: requests fail with Error 1102 and the Worker logs show exceeded CPU time. " +
			"Check Workers observability for the slowest invocations and profile CPU with DevTools. " +
			"Move heavy parsing or crypto out of the hot path, cache results in KV, and raise the CPU limit " +
			"in wrangler configuration only after the profile shows the work is necessary.",
	},
	{
		id: "rb-worker-memory-limit",
		title: "Worker exceeds memory limit",
		body:
			"Symptoms: Error 1102 with memory exceeded, or isolates restarting under load. " +
			"Look for unbounded caches in module scope, large response bodies buffered with arrayBuffer(), " +
			"and WebAssembly memory growth. Stream bodies instead of buffering them and cap in-memory caches.",
	},
	{
		id: "rb-d1-slow-queries",
		title: "D1 queries slow or timing out",
		body:
			"Symptoms: D1 query latency rises and requests time out. Run EXPLAIN QUERY PLAN on the slow query, " +
			"add an index for the filtered columns, and batch writes with db.batch(). " +
			"Check D1 metrics for rows read per query; full table scans are the usual cause of slow queries.",
	},
	{
		id: "rb-kv-stale-reads",
		title: "KV returns stale values after a write",
		body:
			"Symptoms: a value written to KV is not visible in other locations for up to 60 seconds. " +
			"KV is eventually consistent; reads are cached at the edge. If the workflow needs read-after-write " +
			"consistency, move the state to a Durable Object or D1 instead of KV.",
	},
	{
		id: "rb-do-overloaded",
		title: "Durable Object overloaded",
		body:
			"Symptoms: Durable Object is overloaded errors and rising request latency on one object. " +
			"A single Durable Object handles requests one at a time, so a global object becomes a bottleneck. " +
			"Shard state across many Durable Objects keyed by user, room or tenant, and keep blockConcurrencyWhile short.",
	},
	{
		id: "rb-deploy-rollback",
		title: "Roll back a bad Worker deploy",
		body:
			"Symptoms: error rate spikes right after a deploy. List recent versions with wrangler deployments list " +
			"and roll back with wrangler rollback to the last good version. Then use gradual deployments so the " +
			"next deploy reaches a small percentage of traffic before all of it.",
	},
	{
		id: "rb-r2-403",
		title: "R2 requests return 403 Forbidden",
		body:
			"Symptoms: R2 reads or writes fail with 403 Forbidden. Check that the API token has R2 permissions " +
			"for the bucket, that the S3 credentials match the account, and that the bucket binding name in " +
			"wrangler configuration matches the code. Public buckets need a custom domain or r2.dev access enabled.",
	},
	{
		id: "rb-ai-rate-limit",
		title: "Workers AI requests rate limited",
		body:
			"Symptoms: Workers AI calls fail with 429 rate limit errors during traffic peaks. " +
			"Retry with exponential backoff, queue non-interactive inference through Queues, " +
			"and pick a smaller model for high-volume tasks such as classification.",
	},
];
