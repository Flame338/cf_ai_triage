import { decodeCustomBurstInput, decodeRunbookInput } from "../core/playground";
import type { PlaygroundReply } from "../triage/playground";
import type { Admission } from "./admission";
import { readJson } from "./body";

const RUNBOOKS = "/api/runbooks";
const RUNBOOK_PREFIX = "/api/runbooks/";
const PREVIEW = "/api/playground/preview";
const BURST = "/api/playground/burst";

function json(body: unknown, status = 200, headers: HeadersInit = {}): Response {
	return Response.json(body, { status, headers });
}

function methodNotAllowed(allow: string): Response {
	return json({ error: "method not allowed" }, 405, { Allow: allow });
}

function fromRunbookReply(reply: PlaygroundReply): Response {
	if (reply.kind === "error") return json({ error: reply.error }, reply.status);
	if (reply.kind === "runbook") return json({ runbook: reply.runbook }, reply.status);
	if (reply.kind === "deleted") return json({ deleted: reply.id }, 200);
	return json({ error: "unexpected playground reply" }, 500);
}

export async function handlePlaygroundRoute(
	request: Request,
	pathname: string,
	sandbox: ReturnType<Env["SANDBOXES"]["getByName"]>,
	writes: () => Promise<Admission>,
): Promise<Response | null> {
	const method = request.method;
	if (pathname === RUNBOOKS) {
		if (method === "GET") {
			const reply = await sandbox.playground({ type: "list_runbooks" });
			return reply.kind === "runbooks" ? json({ runbooks: reply.runbooks }) : json({ error: "unexpected playground reply" }, 500);
		}
		if (method === "POST") {
			const limited = await writes();
			if (!limited.admitted) return limited.response;
			const body = await readJson(request, decodeRunbookInput);
			if (!body.ok) return json({ error: body.error }, 400);
			return fromRunbookReply(await sandbox.playground({ type: "create_runbook", input: body.value }));
		}
		if (method === "DELETE") {
			const limited = await writes();
			if (!limited.admitted) return limited.response;
			const reply = await sandbox.playground({ type: "clear_runbooks" });
			return reply.kind === "cleared" ? json({ deleted: reply.deleted }) : json({ error: "unexpected playground reply" }, 500);
		}
		return methodNotAllowed("GET, POST, DELETE");
	}
	if (pathname.startsWith(RUNBOOK_PREFIX)) {
		let id: string;
		try {
			id = decodeURIComponent(pathname.slice(RUNBOOK_PREFIX.length));
		} catch {
			return json({ error: "invalid runbook id" }, 400);
		}
		if (id === "") return json({ error: "runbook id is required" }, 400);
		if (method === "PUT") {
			const limited = await writes();
			if (!limited.admitted) return limited.response;
			const body = await readJson(request, decodeRunbookInput);
			if (!body.ok) return json({ error: body.error }, 400);
			return fromRunbookReply(await sandbox.playground({ type: "update_runbook", id, input: body.value }));
		}
		if (method === "DELETE") {
			const limited = await writes();
			if (!limited.admitted) return limited.response;
			return fromRunbookReply(await sandbox.playground({ type: "delete_runbook", id }));
		}
		return methodNotAllowed("PUT, DELETE");
	}
	if (pathname === PREVIEW) {
		if (method !== "POST") return methodNotAllowed("POST");
		const body = await readJson(request, decodeCustomBurstInput);
		if (!body.ok) return json({ error: body.error }, 400);
		const reply = await sandbox.playground({ type: "preview_burst", input: body.value });
		return reply.kind === "preview" ? json(reply.preview) : json({ error: "unexpected playground reply" }, 500);
	}
	if (pathname === BURST) {
		if (method !== "POST") return methodNotAllowed("POST");
		const limited = await writes();
		if (!limited.admitted) return limited.response;
		const body = await readJson(request, decodeCustomBurstInput);
		if (!body.ok) return json({ error: body.error }, 400);
		const reply = await sandbox.playground({ type: "inject_burst", input: body.value });
		if (reply.kind !== "burst") return json({ error: "unexpected playground reply" }, 500);
		if (!reply.result.ok) {
			return json({ error: `system is ${reply.result.health.status}; reset before injecting another failure`, health: reply.result.health }, 409);
		}
		return json(reply.result);
	}
	return null;
}
