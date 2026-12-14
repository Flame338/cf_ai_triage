import { SELF, env } from "cloudflare:test";
import type { PostActionScenario } from "../../src/core/chaos";
import { sessionCookieValue, SESSION_COOKIE } from "../../src/http/session";

/** The sandbox every test visits unless it names another. */
export const SID = "00000000-0000-4000-8000-000000000001";

/** A request carrying a cookie the Worker signed for `sid`. */
export async function signed(input: RequestInfo | URL, init?: RequestInit, sid = SID): Promise<Request> {
	const request = new Request(input, init);
	request.headers.set("Cookie", `${SESSION_COOKIE}=${await sessionCookieValue(env.SESSION_SECRET, sid)}`);
	return request;
}

/** SELF.fetch as the visitor `sid`. */
export async function visit(input: RequestInfo | URL, init?: RequestInit, sid = SID): Promise<Response> {
	return SELF.fetch(await signed(input, init, sid));
}

export function sandbox(sid = SID) {
	return env.MY_DURABLE_OBJECT.getByName(`sandbox:${sid}`);
}

/** Creates a run as POST /api/remediations does: in the sandbox's params, and recorded as the sandbox's own. */
export async function createRun(options: { id: string; params: { scenario?: PostActionScenario } }, sid = SID) {
	const instance = await env.REMEDIATION_WORKFLOW.create({ id: options.id, params: { ...options.params, sandbox: sid } });
	await sandbox(sid).recordRun(options.id);
	return instance;
}
