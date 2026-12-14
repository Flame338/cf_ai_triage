import { createAI } from "agents/models/ai-sdk";
import type { LanguageModel } from "ai";
import { estimateNeurons } from "./core/budget";
import { buildChatPrompt, CHAT_MAX_TOKENS, CHAT_MODEL, citableIds, citedSources, verifyCitations, workersAiChatRunner } from "./core/chat";
import type { ModelRunner } from "./core/diagnosis";
import { decodeChatRequest, decodeKillSwitch, decodeModelText, decodeRemediationRequest, isFailureType, parseSearchQuery, type ParseResult, type SessionId } from "./core/boundaries";
import { type ChaosResult, type ConsoleEvent, type ConsoleState, type DebugStats, type RunView, type SearchHit } from "./core/console";
import { MyDurableObject } from "./triage/durable-object";
import { AiBudget } from "./triage/budget";
import { admit, admitAi } from "./http/admission";
import { readJson } from "./http/body";
import { answerChatCommand, type CommandOutcome } from "./http/chat-command";
import { streamChat } from "./http/chat-stream";
import { sendApproval, triage, viewRun, waitingRuns } from "./http/runs";
import { breakRealApp, realAppCapability, realAppRequests, restoreRealApp } from "./http/real-app";
import { isSimulatedFailureType } from "./core/chaos";
import { targetFor } from "./core/effects";
import { withDate } from "./http/date";
import { resolveSession, withSession } from "./http/session";

import { RemediationWorkflow, type RemediationResult } from "./remediation/workflow";

export { AiBudget, MyDurableObject, RemediationWorkflow, type ChaosResult, type ConsoleEvent, type ConsoleState, type DebugStats, type RemediationResult, type RunView, type SearchHit };

const CHAT_STREAM = "/api/chat/stream";
const CHAOS_PREFIX = "/api/chaos/";
const REMEDIATIONS = "/api/remediations";
const POSTMORTEMS = "/api/postmortems/";
const DOCUMENTS = "/api/documents/";
const WORKFLOW_UNAVAILABLE = "remediation runs need a deployed Workflow, and this deployment has none; Worker previews cannot create one, so run them on production or under npm run dev";
const APPROVAL_SUFFIX = "/approval";

/** The router, with the chat models injected so tests can stand in for Workers AI: one for /api/chat, one for /api/chat/stream. */
export function createHandler(chatRunner: (env: Env) => ModelRunner, streamModel: (env: Env) => LanguageModel = (env) => createAI({ binding: env.AI })(CHAT_MODEL)) {
	return {
		fetch: async (request: Request, env: Env): Promise<Response> => {
			const resolved = await resolveSession(request, env);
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
		const result = await realAppRequests(env.TARGET, sid, Date.now());
		return "unavailable" in result ? json({ error: result.unavailable }, 503) : json(result);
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
		await restoreRealApp(env.TARGET, sid);
		return json(await sandbox.reset());
	}
	if (pathname === REMEDIATIONS) {
		if (method === "GET") {
			const { runIds } = await sandbox.state();
			const runs = await Promise.all(runIds.map((id) => viewRun(env, sid, id)));
			return json({ runs: runs.filter((run) => run !== null) });
		}
		if (method !== "POST") return methodNotAllowed("GET, POST");
		const limited = await aiCalls();
		if (!limited.admitted) return limited.response;
		const body = await readOptionalJson(request, decodeRemediationRequest);
		if (!body.ok) return json({ error: body.error }, 400);
		const { health } = await sandbox.state();
		const params = { ...body.value, sandbox: sid, target: targetFor(health.failureType) };
		let instance: Awaited<ReturnType<Env["REMEDIATION_WORKFLOW"]["create"]>>;
		try {
			instance = await env.REMEDIATION_WORKFLOW.create({ params });
		} catch (error) {
			// Worker previews bind only to a Workflow that already exists and never create one, so there this always fails.
			console.error(JSON.stringify({ event: "workflow_create_failed", error: error instanceof Error ? error.message : String(error) }));
			return json({ error: WORKFLOW_UNAVAILABLE }, 503);
		}
		await sandbox.recordRun(instance.id);
		return json({ id: instance.id, params: body.value, target: params.target, status: await instance.status() }, 202);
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
		const result = isSimulatedFailureType(failureType) ? await sandbox.chaos(failureType) : await breakRealApp(env.TARGET, sandbox, sid);
		if ("unavailable" in result) return json({ error: result.unavailable }, 503);
		if (!result.ok) {
			return json({ error: `system is ${result.health.status}; reset before injecting another failure`, health: result.health }, 409);
		}
		return json(result);
	}
	return json({ error: "not found" }, 404);
}

/**
 * Reads the context from the Durable Object, asks the model outside it, and writes the turn back only once
 * the model has answered, so a failed call leaves no half turn behind.
 */
async function chat(env: Env, sid: SessionId, run: ModelRunner, message: string, approver: string | null): Promise<Response> {
	const stub = triage(env, sid);
	const command = await answerChatCommand(env, sid, message, approver);
	if (command !== null) return commandReply(stub, message, command);

	const [context, waiting] = await Promise.all([stub.chatContext(message), waitingRuns(env, sid)]);
	const prompt = buildChatPrompt(context, message, waiting);
	const admission = await admitAi(env, estimateNeurons(prompt, CHAT_MAX_TOKENS));
	if (!admission.admitted) return admission.response;
	let text: ReturnType<typeof decodeModelText>;
	try {
		text = decodeModelText(await run(prompt));
	} catch (error) {
		text = { ok: false, error: error instanceof Error ? error.message : String(error) };
	}
	if (!text.ok) {
		console.error(JSON.stringify({ event: "chat_model_failed", error: text.error }));
		return json({ error: "the assistant is unavailable; try again shortly" }, 503);
	}
	const answer = verifyCitations(text.value, citableIds(context));
	const sources = citedSources(context, answer.citedIds);
	const messages = await stub.recordChat(message, { answer, sources, held: null });
	return json({ ...answer, sources, messages });
}

/** A chat turn the model took no part in: stored and pushed like any other, with nothing to cite. `sent` says whether this message delivered an approval answer to a run. */
async function commandReply(stub: ReturnType<typeof triage>, message: string, { reply, held, sent }: CommandOutcome): Promise<Response> {
	const answer = { reply, citedIds: [], droppedIds: [] };
	const messages = await stub.recordChat(message, { answer, sources: [], held });
	return json({ ...answer, sources: [], messages, sent });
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
