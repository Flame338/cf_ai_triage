import { decodeApprovalAnswer, decodeKillSwitch, decodeRemediationParams, isFailureType, parseSearchQuery, type ParseResult } from "./core/boundaries";
import type { ChaosResult, ConsoleEvent, ConsoleState, DebugStats, SearchHit } from "./core/console";
import { MyDurableObject } from "./triage/durable-object";

import { APPROVAL_EVENT, RemediationWorkflow, type RemediationResult } from "./remediation/workflow";

export { MyDurableObject, RemediationWorkflow, type ChaosResult, type ConsoleEvent, type ConsoleState, type DebugStats, type RemediationResult, type SearchHit };

const CHAOS_PREFIX = "/api/chaos/";
const REMEDIATIONS = "/api/remediations";
const POSTMORTEMS = "/api/postmortems/";
const APPROVAL_SUFFIX = "/approval";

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
		if (pathname === REMEDIATIONS) {
			if (method !== "POST") return methodNotAllowed("POST");
			const params = await readOptionalJson(request, decodeRemediationParams);
			if (!params.ok) return json({ error: params.error }, 400);
			const instance = await env.REMEDIATION_WORKFLOW.create({ params: params.value });
			return json({ id: instance.id, params: params.value, status: await instance.status() }, 202);
		}
		if (pathname.startsWith(POSTMORTEMS)) {
			if (method !== "DELETE") return methodNotAllowed("DELETE");
			const id = decodeURIComponent(pathname.slice(POSTMORTEMS.length));
			const outcome = await triage(env).forgetPostmortem(id);
			if (outcome === "not_found") return json({ error: `unknown postmortem: ${id}` }, 404);
			if (outcome === "not_generated") return json({ error: `${id} is not a generated postmortem; only pm-learned-* can be deleted` }, 400);
			return json({ deleted: id });
		}
		if (pathname === "/api/known-errors") {
			if (method === "GET") return json({ knownErrors: await triage(env).knownErrors() });
			if (method !== "DELETE") return methodNotAllowed("GET, DELETE");
			return json({ deleted: await triage(env).forgetKnownErrors() });
		}
		if (pathname === "/api/kill-switch") {
			if (method === "GET") return json({ enabled: await triage(env).killSwitch() });
			if (method !== "POST") return methodNotAllowed("GET, POST");
			const body = await readJson(request, decodeKillSwitch);
			if (!body.ok) return json({ error: body.error }, 400);
			return json({ enabled: await triage(env).setKillSwitch(body.value.enabled) });
		}
		if (pathname.startsWith(`${REMEDIATIONS}/`) && pathname.endsWith(APPROVAL_SUFFIX)) {
			if (method !== "POST") return methodNotAllowed("POST");
			const id = pathname.slice(REMEDIATIONS.length + 1, -APPROVAL_SUFFIX.length);
			const instance = await env.REMEDIATION_WORKFLOW.get(id).catch(() => null);
			if (instance === null) return json({ error: `unknown remediation: ${id}` }, 404);
			const answer = await readJson(request, decodeApprovalAnswer);
			if (!answer.ok) return json({ error: answer.error }, 400);
			await instance.sendEvent({ type: APPROVAL_EVENT, payload: answer.value });
			return json({ id, sent: answer.value }, 202);
		}
		if (pathname.startsWith(`${REMEDIATIONS}/`)) {
			if (method !== "GET") return methodNotAllowed("GET");
			const id = pathname.slice(REMEDIATIONS.length + 1);
			const instance = await env.REMEDIATION_WORKFLOW.get(id).catch(() => null);
			if (instance === null) return json({ error: `unknown remediation: ${id}` }, 404);
			return json({ id, ...(await instance.status()), guardChecks: await triage(env).guardChecks(id) });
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

async function readJson<T>(request: Request, decode: (value: unknown) => ParseResult<T>): Promise<ParseResult<T>> {
	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return { ok: false, error: "body must be JSON" };
	}
	return decode(body);
}

/** Like readJson, but an empty body (which Workers still hands over as a stream) decodes as undefined. */
async function readOptionalJson<T>(request: Request, decode: (value: unknown) => ParseResult<T>): Promise<ParseResult<T>> {
	const text = await request.text();
	if (text.trim() === "") return decode(undefined);
	try {
		return decode(JSON.parse(text));
	} catch {
		return { ok: false, error: "body must be JSON" };
	}
}

function methodNotAllowed(allow: string): Response {
	return json({ error: "method not allowed" }, 405, { Allow: allow });
}

function json(body: unknown, status = 200, headers: HeadersInit = {}): Response {
	return Response.json(body, { status, headers });
}
