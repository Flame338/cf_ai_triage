import { isFailureType, parseSearchQuery } from "./boundaries";
import { MyDurableObject, type ChaosResult, type ConsoleEvent, type ConsoleState, type DebugStats, type SearchHit } from "./triage-do";

export { MyDurableObject, type ChaosResult, type ConsoleEvent, type ConsoleState, type DebugStats, type SearchHit };

const CHAOS_PREFIX = "/api/chaos/";

export default {
	async fetch(request, env): Promise<Response> {
		const { pathname, searchParams } = new URL(request.url);
		const method = request.method;

		if (pathname === "/api/ws") {
			// The Durable Object accepts the socket; forwarding the request keeps the upgrade intact.
			return triage(env).fetch(request);
		}
		if (pathname === "/api/search") {
			if (method !== "GET") return methodNotAllowed("GET");
			const parsed = parseSearchQuery(searchParams);
			if (!parsed.ok) return json({ error: parsed.error }, 400);
			const { query, limit, kind } = parsed.value;
			const results = await triage(env).search(query, limit, kind);
			return json({ query, kind, count: results.length, results });
		}
		if (pathname === "/api/debug/stats") {
			if (method !== "GET") return methodNotAllowed("GET");
			return json(await triage(env).debugStats());
		}
		if (pathname === "/api/state") {
			if (method !== "GET") return methodNotAllowed("GET");
			return json(await triage(env).state());
		}
		if (pathname === "/api/reset") {
			if (method !== "POST") return methodNotAllowed("POST");
			return json(await triage(env).reset());
		}
		if (pathname.startsWith(CHAOS_PREFIX)) {
			const failureType = pathname.slice(CHAOS_PREFIX.length);
			if (!isFailureType(failureType)) return json({ error: `unknown failure type: ${failureType}` }, 404);
			if (method !== "POST") return methodNotAllowed("POST");
			const result: ChaosResult = await triage(env).chaos(failureType);
			if (!result.ok) {
				return json({ error: `system is ${result.health.status}; reset before injecting another failure`, health: result.health }, 409);
			}
			return json(result);
		}
		return json({ error: "not found" }, 404);
	},
} satisfies ExportedHandler<Env>;

function triage(env: Env) {
	return env.MY_DURABLE_OBJECT.getByName("triage");
}

function methodNotAllowed(allow: string): Response {
	return json({ error: "method not allowed" }, 405, { Allow: allow });
}

function json(body: unknown, status = 200, headers: HeadersInit = {}): Response {
	return Response.json(body, { status, headers });
}
