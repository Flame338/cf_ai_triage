import { DurableObject } from "cloudflare:workers";
import { instantiateLuxCore, LuxIndex, type LuxCoreModule } from "./luxcore";
import { SAMPLE_RUNBOOKS, type Runbook } from "./runbooks";

export interface RunbookHit {
	rank: number;
	id: string;
	title: string;
	score: number;
	snippet: string;
}

const MAX_QUERY_LENGTH = 256;
const DEFAULT_LIMIT = 5;
const MAX_LIMIT = 20;

/**
 * Holds a LuxCore index of the sample runbooks. The WebAssembly.Module is compiled once at upload
 * (the static import in ./luxcore); each Durable Object instance gets its own WebAssembly.Instance,
 * linear memory and index, so no mutable state lives at module scope.
 */
export class MyDurableObject extends DurableObject<Env> {
	private lux!: LuxCoreModule;
	private index!: LuxIndex;
	private readonly runbooks = new Map<string, Runbook>();

	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env);
		// No request reaches the object until LuxCore is instantiated and the runbooks are indexed.
		// If this throws, the runtime resets the object and the next request tries again.
		ctx.blockConcurrencyWhile(async () => {
			const lux = await instantiateLuxCore();
			const index = LuxIndex.create(lux);
			try {
				for (const runbook of SAMPLE_RUNBOOKS) {
					index.add(runbook.id, runbook.title, runbook.body);
					this.runbooks.set(runbook.id, runbook);
				}
			} catch (error) {
				index.free();
				throw error;
			}
			this.lux = lux;
			this.index = index;
		});
	}

	/** Runbooks matching the query's terms, best first. */
	searchRunbooks(query: string, limit: number): RunbookHit[] {
		return this.index.search(query, limit).map((hit, i) => ({
			rank: i + 1,
			id: hit.key,
			title: this.runbooks.get(hit.key)?.title ?? hit.key,
			score: hit.score,
			snippet: this.index.snippet(hit.key, "body", query, { length: 160, startMarker: "**", endMarker: "**" }) ?? "",
		}));
	}
}

export default {
	async fetch(request, env): Promise<Response> {
		const url = new URL(request.url);
		if (url.pathname === "/api/runbooks/search") {
			if (request.method !== "GET") {
				return json({ error: "method not allowed" }, 405, { Allow: "GET" });
			}
			return searchRunbooks(url, env);
		}
		return json({ error: "not found" }, 404);
	},
} satisfies ExportedHandler<Env>;

async function searchRunbooks(url: URL, env: Env): Promise<Response> {
	const query = (url.searchParams.get("q") ?? "").trim();
	if (query === "") {
		return json({ error: "q is required" }, 400);
	}
	if (query.length > MAX_QUERY_LENGTH) {
		return json({ error: `q is longer than ${MAX_QUERY_LENGTH} characters` }, 400);
	}

	const limitParam = url.searchParams.get("limit");
	const limit = limitParam === null ? DEFAULT_LIMIT : Number(limitParam);
	if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
		return json({ error: `limit must be an integer from 1 to ${MAX_LIMIT}` }, 400);
	}

	const stub = env.MY_DURABLE_OBJECT.getByName("runbooks");
	const results = await stub.searchRunbooks(query, limit);
	return json({ query, count: results.length, results });
}

function json(body: unknown, status = 200, headers: HeadersInit = {}): Response {
	return Response.json(body, { status, headers });
}
