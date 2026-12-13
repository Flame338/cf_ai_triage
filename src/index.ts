import { buildChatPrompt, citableIds, verifyCitations, workersAiChatRunner } from "./core/chat";
import type { ModelRunner } from "./core/diagnosis";
import { decodeApprovalAnswer, decodeChatRequest, decodeKillSwitch, decodeModelText, decodeRemediationParams, decodeStabilizationSeconds, DEFAULT_STABILIZATION_SECONDS, isFailureType, parseSearchQuery, type ParseResult } from "./core/boundaries";
import { projectRun, type ChaosResult, type ConsoleEvent, type ConsoleState, type DebugStats, type RunView, type SearchHit } from "./core/console";
import { MyDurableObject } from "./triage/durable-object";

import { APPROVAL_EVENT, RemediationWorkflow, type RemediationResult } from "./remediation/workflow";

export { MyDurableObject, RemediationWorkflow, type ChaosResult, type ConsoleEvent, type ConsoleState, type DebugStats, type RemediationResult, type RunView, type SearchHit };

const CHAOS_PREFIX = "/api/chaos/";
const REMEDIATIONS = "/api/remediations";
const POSTMORTEMS = "/api/postmortems/";
const APPROVAL_SUFFIX = "/approval";

/** The router, with the chat model injected so tests can stand in for Workers AI. */
export function createHandler(chatRunner: (env: Env) => ModelRunner) {
	return {
		fetch: (request: Request, env: Env): Promise<Response> => route(request, env, chatRunner(env)),
	} satisfies ExportedHandler<Env>;
}

export default createHandler((env) => workersAiChatRunner(env.AI));

async function route(request: Request, env: Env, chatRunner: ModelRunner): Promise<Response> {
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
	if (pathname === "/api/chat") {
		if (method !== "POST") return methodNotAllowed("POST");
		const body = await readJson(request, decodeChatRequest);
		if (!body.ok) return json({ error: body.error }, 400);
		return chat(env, chatRunner, body.value.message);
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

function triage(env: Env) {
	return env.MY_DURABLE_OBJECT.getByName("triage");
}

/**
 * Reads the context from the Durable Object, asks the model outside it, and writes the turn back only once
 * the model has answered, so a failed call leaves no half turn behind.
 */
async function chat(env: Env, run: ModelRunner, message: string): Promise<Response> {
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
	const messages = await stub.recordChat(message, answer);
	const sources = [...context.runbooks, ...context.postmortems].filter((doc) => answer.citedIds.includes(doc.id));
	return json({ ...answer, sources, messages });
}

/** A run's stages for the console, or null when the Workflows binding no longer knows the instance. */
async function viewRun(env: Env, id: string): Promise<RunView | null> {
	const instance = await env.REMEDIATION_WORKFLOW.get(id).catch(() => null);
	if (instance === null) return null;
	const stub = triage(env);
	const [{ status, output, error }, guardChecks, proposal] = await Promise.all([instance.status(), stub.guardChecks(id), stub.runProposal(id)]);
	const stabilization = decodeStabilizationSeconds(env.VERIFY_STABILIZATION_SECONDS);
	return projectRun(id, status, guardChecks, proposal, stabilization.ok ? stabilization.value : DEFAULT_STABILIZATION_SECONDS, output ?? null, error?.message ?? null);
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
