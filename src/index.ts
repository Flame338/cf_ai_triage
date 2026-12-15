import { createAI } from "agents/models/ai-sdk";
import type { LanguageModel } from "ai";
import { CHAT_MODEL, MODEL_UNAVAILABLE, workersAiChatRunner } from "./core/chat";
import type { ModelRunner } from "./core/diagnosis";
import { decodeChatRequest, decodeKillSwitch, decodeRemediationRequest, isFailureType, parseSearchQuery, type SessionId } from "./core/boundaries";
import { type ChaosResult, type ConsoleEvent, type ConsoleState, type DebugStats, type RunView, type SearchHit } from "./core/console";
import { MyDurableObject } from "./triage/durable-object";
import { AiBudget } from "./triage/budget";
import { admit } from "./http/admission";
import { readJson } from "./http/body";
import { streamChat } from "./http/chat-stream";
import { beginChatTurn } from "./http/chat-turn";
import { listRuns, sendApproval, startRun, triage, viewRun } from "./http/runs";
import { realAppCapability, realAppRequests } from "./http/real-app";
import { specFor } from "./core/effects";
import { remediationTarget, resetEverything } from "./remediation/target";
import { resolveSession, withSession } from "./http/session";
import { isPrivate, LIVE_ACCESS, resolvePrivateSession, type AccessDeps } from "./http/access";

import { RemediationWorkflow, type RemediationResult } from "./remediation/workflow";

export { AiBudget, MyDurableObject, RemediationWorkflow, type ChaosResult, type ConsoleEvent, type ConsoleState, type DebugStats, type RemediationResult, type RunView, type SearchHit };

const CHAT_STREAM = "/api/chat/stream";
const CHAOS_PREFIX = "/api/chaos/";
const REMEDIATIONS = "/api/remediations";
const POSTMORTEMS = "/api/postmortems/";
const DOCUMENTS = "/api/documents/";
const APPROVAL_SUFFIX = "/approval";

/**
 * The router, with the chat models injected so tests can stand in for Workers AI: one for /api/chat, one for /api/chat/stream.
 * `access` fetches Cloudflare Access signing keys in private mode; tests hand in their own.
 */
export function createHandler(
	chatRunner: (env: Env) => ModelRunner,
	streamModel: (env: Env) => LanguageModel = (env) => createAI({ binding: env.AI })(CHAT_MODEL),
	access: AccessDeps = LIVE_ACCESS,
) {
	return {
		fetch: async (request: Request, env: Env): Promise<Response> => {
			const resolved = isPrivate(env) ? await resolvePrivateSession(request, env, access) : await resolveSession(request, env);
			if (!resolved.ok) return resolved.response;
			return withSession(withDate(await route(request, env, resolved.session.sid, chatRunner(env), streamModel)), resolved.session);
		},
	} satisfies ExportedHandler<Env>;
}

export default createHandler((env) => workersAiChatRunner(env.AI));

async function route(request: Request, env: Env, sid: SessionId, chatRunner: ModelRunner, streamModel: (env: Env) => LanguageModel): Promise<Response> {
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
	if (pathname === "/api/chat") {
		if (method !== "POST") return methodNotAllowed("POST");
		const limited = await aiCalls();
		if (!limited.admitted) return limited.response;
		const body = await readJson(request, decodeChatRequest);
		if (!body.ok) return json({ error: body.error }, 400);
		return chat(env, sid, chatRunner, body.value.message, body.value.approver);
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
		const body = await readJson(request, decodeKillSwitch);
		if (!body.ok) return json({ error: body.error }, 400);
		return json({ enabled: await sandbox.setKillSwitch(body.value.enabled) });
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

async function chat(env: Env, sid: SessionId, run: ModelRunner, message: string, approver: string | null): Promise<Response> {
	const turn = await beginChatTurn(env, sid, message, approver);
	if (turn.kind === "refused") return turn.response;
	if (turn.kind === "command") {
		const { grounding, messages } = await turn.record();
		return json({ reply: grounding.reply, citedIds: grounding.citedIds, droppedIds: grounding.droppedIds, sources: [], messages, sent: grounding.sent });
	}
	const draft = await turn.ask(run);
	if (!draft.ok) return json({ error: MODEL_UNAVAILABLE }, 503);
	const { grounding, messages } = await draft.record();
	return json({ reply: grounding.reply, citedIds: grounding.citedIds, droppedIds: grounding.droppedIds, sources: grounding.sources, messages });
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
