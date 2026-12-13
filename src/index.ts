import { createAI } from "agents/models/ai-sdk";
import type { LanguageModel } from "ai";
import { buildChatPrompt, CHAT_MODEL, citableIds, citedSources, verifyCitations, workersAiChatRunner } from "./core/chat";
import type { ModelRunner } from "./core/diagnosis";
import { decodeChatRequest, decodeKillSwitch, decodeModelText, decodeRemediationParams, isFailureType, parseSearchQuery, type ParseResult } from "./core/boundaries";
import { type ChaosResult, type ConsoleEvent, type ConsoleState, type DebugStats, type RunView, type SearchHit } from "./core/console";
import { MyDurableObject } from "./triage/durable-object";
import { readJson } from "./http/body";
import { answerChatCommand, type CommandOutcome } from "./http/chat-command";
import { streamChat } from "./http/chat-stream";
import { sendApproval, triage, viewRun } from "./http/runs";

import { RemediationWorkflow, type RemediationResult } from "./remediation/workflow";

export { MyDurableObject, RemediationWorkflow, type ChaosResult, type ConsoleEvent, type ConsoleState, type DebugStats, type RemediationResult, type RunView, type SearchHit };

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
		fetch: (request: Request, env: Env): Promise<Response> => route(request, env, chatRunner(env), streamModel),
	} satisfies ExportedHandler<Env>;
}

export default createHandler((env) => workersAiChatRunner(env.AI));

async function route(request: Request, env: Env, chatRunner: ModelRunner, streamModel: (env: Env) => LanguageModel): Promise<Response> {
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
	if (pathname === CHAT_STREAM) {
		if (method !== "POST") return methodNotAllowed("POST");
		return streamChat(request, env, streamModel(env));
	}
	if (pathname === "/api/chat") {
		if (method !== "POST") return methodNotAllowed("POST");
		const body = await readJson(request, decodeChatRequest);
		if (!body.ok) return json({ error: body.error }, 400);
		return chat(env, chatRunner, body.value.message, body.value.approver);
	}
	if (pathname === "/api/reset") {
		if (method !== "POST") return methodNotAllowed("POST");
		return json(await triage(env).reset());
	}
	if (pathname === REMEDIATIONS) {
		if (method === "GET") {
			const { runIds } = await triage(env).state();
			const runs = await Promise.all(runIds.map((id) => viewRun(env, id)));
			return json({ runs: runs.filter((run) => run !== null) });
		}
		if (method !== "POST") return methodNotAllowed("GET, POST");
		const params = await readOptionalJson(request, decodeRemediationParams);
		if (!params.ok) return json({ error: params.error }, 400);
		let instance: Awaited<ReturnType<Env["REMEDIATION_WORKFLOW"]["create"]>>;
		try {
			instance = await env.REMEDIATION_WORKFLOW.create({ params: params.value });
		} catch (error) {
			// Worker previews bind only to a Workflow that already exists and never create one, so there this always fails.
			console.error(JSON.stringify({ event: "workflow_create_failed", error: error instanceof Error ? error.message : String(error) }));
			return json({ error: WORKFLOW_UNAVAILABLE }, 503);
		}
		return json({ id: instance.id, params: params.value, status: await instance.status() }, 202);
	}
	if (pathname.startsWith(DOCUMENTS)) {
		if (method !== "GET") return methodNotAllowed("GET");
		const id = decodeURIComponent(pathname.slice(DOCUMENTS.length));
		const doc = await triage(env).document(id);
		if (doc === null) return json({ error: `unknown document: ${id}` }, 404);
		return json(doc);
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
		const body = await readJson(request, (value) => ({ ok: true, value }));
		if (!body.ok) return json({ error: body.error }, 400);
		const sent = await sendApproval(env, id, body.value);
		if (!sent.ok) return json({ error: sent.error }, sent.status);
		return json({ id, sent: sent.answer }, 202);
	}
	if (pathname.startsWith(`${REMEDIATIONS}/`)) {
		if (method !== "GET") return methodNotAllowed("GET");
		const id = pathname.slice(REMEDIATIONS.length + 1);
		const run = await viewRun(env, id);
		if (run === null) return json({ error: `unknown remediation: ${id}` }, 404);
		return json(run);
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
}

/**
 * Reads the context from the Durable Object, asks the model outside it, and writes the turn back only once
 * the model has answered, so a failed call leaves no half turn behind.
 */
async function chat(env: Env, run: ModelRunner, message: string, approver: string | null): Promise<Response> {
	const command = await answerChatCommand(env, message, approver);
	if (command !== null) return commandReply(env, message, command);

	const stub = triage(env);
	const context = await stub.chatContext(message);
	let text: ReturnType<typeof decodeModelText>;
	try {
		text = decodeModelText(await run(buildChatPrompt(context, message)));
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
async function commandReply(env: Env, message: string, { reply, held, sent }: CommandOutcome): Promise<Response> {
	const answer = { reply, citedIds: [], droppedIds: [] };
	const messages = await triage(env).recordChat(message, { answer, sources: [], held });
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
