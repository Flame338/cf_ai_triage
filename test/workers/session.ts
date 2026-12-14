import { SELF, env } from "cloudflare:test";
import { isSessionId, type SessionId } from "../../src/core/boundaries";
import type { PostActionScenario } from "../../src/core/chaos";
import { sessionCookieValue, SESSION_COOKIE } from "../../src/http/session";

export function sessionId(text: string): SessionId {
	if (!isSessionId(text)) throw new Error(`${text} is not a session id`);
	return text;
}

export const SID = sessionId("00000000-0000-4000-8000-000000000001");

export async function signed(input: RequestInfo | URL, init?: RequestInit, sid = SID): Promise<Request> {
	const request = new Request(input, init);
	request.headers.set("Cookie", `${SESSION_COOKIE}=${await sessionCookieValue(env.SESSION_SECRET, sid)}`);
	return request;
}

export async function visit(input: RequestInfo | URL, init?: RequestInit, sid = SID): Promise<Response> {
	return SELF.fetch(await signed(input, init, sid));
}

export function sandbox(sid = SID) {
	return env.SANDBOXES.getByName(`sandbox:${sid}`);
}

export async function createRun(options: { id: string; params: { scenario?: PostActionScenario; target?: "simulated" | "service" } }, sid = SID) {
	const instance = await env.REMEDIATION_WORKFLOW.create({ id: options.id, params: { ...options.params, sandbox: sid } });
	await sandbox(sid).recordRun(options.id);
	return instance;
}
