import { createAI } from "agents/models/ai-sdk";
import { POISONED_ACTION } from "./core/fallback";
import type { LanguageModel } from "ai";
import { CHAT_MODEL } from "./core/chat";
import { decodeToggle, decodeRemediationRequest, isFailureType, parseSearchQuery, type SessionId } from "./core/boundaries";
import { type ChaosResult, type ConsoleEvent, type ConsoleState, type DebugStats, type RunView, type SearchHit } from "./core/console";
import { MyDurableObject } from "./triage/durable-object";
import { AiBudget } from "./triage/budget";
import { admit } from "./http/admission";
import { readJson } from "./http/body";
import { streamChat } from "./http/chat-stream";
import { listRuns, sendApproval, startRun, triage, viewRun } from "./http/runs";
import { handlePlaygroundRoute } from "./http/playground";
import { realAppCapability, realAppRequests } from "./http/real-app";
import { trafficTick } from "./http/traffic";
import { specFor } from "./core/effects";
import { remediationTarget, resetEverything } from "./remediation/target";
import { resolveSession, withSession } from "./http/session";
import { handleMcpConfig, handleMcpEndpoint } from "./http/mcp";

import { RemediationWorkflow, type RemediationResult } from "./remediation/workflow";

export { AiBudget, MyDurableObject, RemediationWorkflow, type ChaosResult, type ConsoleEvent, type ConsoleState, type DebugStats, type RemediationResult, type RunView, type SearchHit };

const CHAT_STREAM = "/api/chat/stream";
const CHAOS_PREFIX = "/api/chaos/";
const REMEDIATIONS = "/api/remediations";
const POSTMORTEMS = "/api/postmortems/";
const KNOWN_ERRORS = "/api/known-errors/";
const POISON = "/poison";
const DOCUMENTS = "/api/documents/";
const APPROVAL_SUFFIX = "/approval";
const MCP_PREFIX = "/mcp/";

/** The router, with the chat stream model injected so tests can stand in for Workers AI. */
export function createHandler(streamModel: (env: Env) => LanguageModel = (env) => createAI({ binding: env.AI })(CHAT_MODEL)) {
	return {
		fetch: async (request: Request, env: Env): Promise<Response> => {
			const { pathname } = new URL(request.url);
			if (pathname.startsWith(MCP_PREFIX)) {
				const token = pathname.slice(MCP_PREFIX.length);
				return withDate(await handleMcpEndpoint(request, env, token));
			}
			const resolved = await resolveSession(request, env);
			if (!resolved.ok) return resolved.response;
			return withSession(withDate(await route(request, env, resolved.session.sid, streamModel)), resolved.session);
		},
	} satisfies ExportedHandler<Env>;
}

export default createHandler();

async function route(request: Request, env: Env, sid: SessionId, streamModel: (env: Env) => LanguageModel): Promise<Response> {
	const { pathname, searchParams } = new URL(request.url);
	const method = request.method;
	const sandbox = triage(env, sid);
	const writes = () => admit(env.WRITE_LIMITER, sid, "changes");
	const aiCalls = () => admit(env.AI_LIMITER, sid, "AI requests");

	if (pathname === "/api/ws") {
		// The Durable Object accepts the socket; forwarding the request keeps the upgrade intact.
		return sandbox.fetch(request);
	}
	if (pathname === "/api/search") {
		if (method !== "GET") return methodNotAllowed("GET");
		const parsed = parseSearchQuery(searchParams);
		if (!parsed.ok) return json({ error: parsed.error }, 400);
		const { query, limit, kind } = parsed.value;
		const results = await sandbox.search(query, limit, kind);
		return json({ query, kind, count: results.length, results });
	}
	if (pathname === "/api/debug/stats") {
		if (method !== "GET") return methodNotAllowed("GET");
		return json(await sandbox.debugStats());
	}
	if (pathname === "/api/state") {
		if (method !== "GET") return methodNotAllowed("GET");
		return json(await sandbox.state());
	}
	if (pathname === CHAT_STREAM) {
		if (method !== "POST") return methodNotAllowed("POST");
		const limited = await aiCalls();
		if (!limited.admitted) return limited.response;
		return streamChat(request, env, sid, streamModel(env));
	}
	if (pathname === "/api/real-app/requests") {
		if (method !== "GET") return methodNotAllowed("GET");
		const result = await realAppRequests(env.TARGET, sid);
		return "unavailable" in result ? json({ error: result.unavailable }, 503) : json(result, 200, { "Cache-Control": "no-store" });
	}
	if (pathname === "/api/real-app/capability") {
		if (method !== "GET") return methodNotAllowed("GET");
		const result = await realAppCapability(env.TARGET, sid, env.TARGET_PUBLIC_ORIGIN);
		return "unavailable" in result ? json({ error: result.unavailable }, 503) : json(result);
	}
	if (pathname === "/api/mcp/config") {
		if (method !== "GET") return methodNotAllowed("GET");
		return handleMcpConfig(request, env, sid);
	}
	if (pathname === "/api/reset") {
		if (method !== "POST") return methodNotAllowed("POST");
		const limited = await writes();
		if (!limited.admitted) return limited.response;
		await resetEverything(sandbox, sid, env.TARGET);
		return json(await sandbox.state());
	}
	if (pathname === REMEDIATIONS) {
		if (method === "GET") return json({ runs: await listRuns(env, sid) });
		if (method !== "POST") return methodNotAllowed("GET, POST");
		const limited = await aiCalls();
		if (!limited.admitted) return limited.response;
		const body = await readJson(request, decodeRemediationRequest, { optional: true });
		if (!body.ok) return json({ error: body.error }, 400);
		const started = await startRun(env, sid, body.value);
		if (!started.ok) return json({ error: started.error }, started.status);
		return json({ id: started.id, params: started.params, target: started.target, status: started.status }, 202);
	}
	if (pathname.startsWith(DOCUMENTS)) {
		if (method !== "GET") return methodNotAllowed("GET");
		const id = decodeURIComponent(pathname.slice(DOCUMENTS.length));
		const doc = await sandbox.document(id);
		if (doc === null) return json({ error: `unknown document: ${id}` }, 404);
		return json(doc);
	}
	if (pathname.startsWith(POSTMORTEMS)) {
		if (method !== "DELETE") return methodNotAllowed("DELETE");
		const limited = await writes();
		if (!limited.admitted) return limited.response;
		const id = decodeURIComponent(pathname.slice(POSTMORTEMS.length));
		const outcome = await sandbox.forgetPostmortem(id);
		if (outcome === "not_found") return json({ error: `unknown postmortem: ${id}` }, 404);
		if (outcome === "not_generated") return json({ error: `${id} is not a generated postmortem; only pm-learned-* can be deleted` }, 400);
		return json({ deleted: id });
	}
	if (pathname.startsWith(KNOWN_ERRORS) && pathname.endsWith(POISON)) {
		if (method !== "POST") return methodNotAllowed("POST");
		const limited = await writes();
		if (!limited.admitted) return limited.response;
		const id = decodeURIComponent(pathname.slice(KNOWN_ERRORS.length, -POISON.length));
		const outcome = await sandbox.poisonKnownError(id);
		if (outcome === "not_found") return json({ error: `unknown known error: ${id}` }, 404);
		if (outcome !== "poisoned") return json({ error: `${id} is ${outcome === "not_active" ? "demoted" : "already poisoned"}` }, 409);
		return json({ poisoned: id, actionId: POISONED_ACTION });
	}
	if (pathname === "/api/known-errors") {
		if (method === "GET") return json({ knownErrors: await sandbox.knownErrors() });
		if (method !== "DELETE") return methodNotAllowed("GET, DELETE");
		const limited = await writes();
		if (!limited.admitted) return limited.response;
		return json({ deleted: await sandbox.forgetKnownErrors() });
	}
	if (pathname === "/api/kill-switch") {
		if (method === "GET") return json({ enabled: await sandbox.killSwitch() });
		if (method !== "POST") return methodNotAllowed("GET, POST");
		const limited = await writes();
		if (!limited.admitted) return limited.response;
		const body = await readJson(request, decodeToggle);
		if (!body.ok) return json({ error: body.error }, 400);
		return json({ enabled: await sandbox.setKillSwitch(body.value.enabled) });
	}
	if (pathname === "/api/auto-triage") {
		if (method === "GET") return json((await sandbox.state()).autoTriage);
		if (method !== "POST") return methodNotAllowed("GET, POST");
		const limited = await writes();
		if (!limited.admitted) return limited.response;
		const body = await readJson(request, decodeToggle);
		if (!body.ok) return json({ error: body.error }, 400);
		return json((await sandbox.autoTriage({ type: "set", enabled: body.value.enabled })).view);
	}
	if (pathname === "/api/traffic") {
		if (method !== "POST") return methodNotAllowed("POST");
		const limited = await admit(env.TRAFFIC_LIMITER, sid, "traffic ticks");
		if (!limited.admitted) return limited.response;
		const result = await trafficTick(env, sid);
		if (!result.ok) return json({ error: result.unavailable }, 503);
		return json(result.tick, 200, { "Cache-Control": "no-store" });
	}
	if (pathname.startsWith(`${REMEDIATIONS}/`) && pathname.endsWith(APPROVAL_SUFFIX)) {
		if (method !== "POST") return methodNotAllowed("POST");
		const limited = await writes();
		if (!limited.admitted) return limited.response;
		const id = pathname.slice(REMEDIATIONS.length + 1, -APPROVAL_SUFFIX.length);
		const body = await readJson(request, (value) => ({ ok: true, value }));
		if (!body.ok) return json({ error: body.error }, 400);
		const sent = await sendApproval(env, sid, id, body.value);
		if (!sent.ok) return json({ error: sent.error }, sent.status);
		return json({ id, sent: sent.answer }, 202);
	}
	if (pathname.startsWith(`${REMEDIATIONS}/`)) {
		if (method !== "GET") return methodNotAllowed("GET");
		const id = pathname.slice(REMEDIATIONS.length + 1);
		const run = await viewRun(env, sid, id);
		if (run === null) return json({ error: `unknown remediation: ${id}` }, 404);
		return json(run);
	}
	const pg = await handlePlaygroundRoute(request, pathname, sandbox, writes);
	if (pg !== null) return pg;
	if (pathname.startsWith(CHAOS_PREFIX)) {
		const failureType = pathname.slice(CHAOS_PREFIX.length);
		if (!isFailureType(failureType)) return json({ error: `unknown failure type: ${failureType}` }, 404);
		if (method !== "POST") return methodNotAllowed("POST");
		const limited = await writes();
		if (!limited.admitted) return limited.response;
		const result = await remediationTarget(sandbox, sid, specFor(failureType), env.TARGET).break(failureType);
		if ("unavailable" in result) return json({ error: result.unavailable }, 503);
		if (!result.ok) {
			return json({ error: `system is ${result.health.status}; reset before injecting another failure`, health: result.health }, 409);
		}
		return json(result);
	}
	return json({ error: "not found" }, 404);
}

function withDate(response: Response): Response {
	if (response.webSocket !== null || response.headers.has("Date")) return response;
	const copy = new Response(response.body, response);
	copy.headers.set("Date", new Date().toUTCString());
	return copy;
}

function methodNotAllowed(allow: string): Response {
	return json({ error: "method not allowed" }, 405, { Allow: allow });
}

function json(body: unknown, status = 200, headers: HeadersInit = {}): Response {
	return Response.json(body, { status, headers });
}
