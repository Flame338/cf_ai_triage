import { parseSearchQuery } from "./boundaries";
import { MyDurableObject, type DebugStats, type SearchHit } from "./triage-do";

export { MyDurableObject, type DebugStats, type SearchHit };

export default {
	async fetch(request, env): Promise<Response> {
		const url = new URL(request.url);
		if (url.pathname !== "/api/search" && url.pathname !== "/api/debug/stats") {
			return json({ error: "not found" }, 404);
		}
		if (request.method !== "GET") {
			return json({ error: "method not allowed" }, 405, { Allow: "GET" });
		}
		if (url.pathname === "/api/debug/stats") {
			return json(await triage(env).debugStats());
		}

		const parsed = parseSearchQuery(url.searchParams);
		if (!parsed.ok) {
			return json({ error: parsed.error }, 400);
		}
		const { query, limit, kind } = parsed.value;
		const results = await triage(env).search(query, limit, kind);
		return json({ query, kind, count: results.length, results });
	},
} satisfies ExportedHandler<Env>;

function triage(env: Env) {
	return env.MY_DURABLE_OBJECT.getByName("triage");
}

function json(body: unknown, status = 200, headers: HeadersInit = {}): Response {
	return Response.json(body, { status, headers });
}
