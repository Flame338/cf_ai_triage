import type { SessionId } from "../core/boundaries";
import {
	MCP_PROTOCOL_VERSION,
	MCP_SERVER_INFO,
	MCP_TOOLS,
	decodeApproveRunArgs,
	decodeGetRunArgs,
	decodeMcpRequest,
	decodeSearchRunbooksArgs,
	jsonRpcError,
	jsonRpcResult,
	mcpToolResult,
	type McpRequestId,
} from "../core/mcp";
import { admit } from "./admission";
import { mintMcpToken, resolveMcpToken } from "./mcp-auth";
import { sendApproval, triage, viewRun, waitingRuns } from "./runs";

const CORS_HEADERS: Record<string, string> = {
	"Access-Control-Allow-Origin": "*",
	"Access-Control-Allow-Methods": "POST, DELETE, OPTIONS",
	"Access-Control-Allow-Headers": "Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version",
};

function mcpJson(body: unknown, status = 200, extra: Record<string, string> = {}): Response {
	return Response.json(body, { status, headers: { ...CORS_HEADERS, "Cache-Control": "no-store", ...extra } });
}

/** Returns the visitor's deterministic MCP capability URL and tool catalog. */
export async function handleMcpConfig(request: Request, env: Env, sid: SessionId): Promise<Response> {
	if (!env.SESSION_SECRET) {
		return Response.json({ error: "SESSION_SECRET is not configured" }, { status: 500 });
	}
	const token = await mintMcpToken(env.SESSION_SECRET, sid);
	const url = `${new URL(request.url).origin}/mcp/${token}`;
	return Response.json({
		url,
		serverName: MCP_SERVER_INFO.name,
		protocolVersion: MCP_PROTOCOL_VERSION,
		tools: MCP_TOOLS.map(({ name, description }) => ({ name, description })),
	});
}

/** Streamable HTTP MCP JSON-RPC endpoint authenticated via capability token. */
export async function handleMcpEndpoint(request: Request, env: Env, token: string): Promise<Response> {
	if (request.method === "OPTIONS" || request.method === "DELETE") {
		return new Response(null, { status: 204, headers: CORS_HEADERS });
	}
	if (request.method !== "POST") {
		return mcpJson({ error: "method not allowed" }, 405, { Allow: "POST, DELETE, OPTIONS" });
	}
	if (!env.SESSION_SECRET) {
		return mcpJson(jsonRpcError(null, -32001, "MCP authentication is not configured"), 500);
	}
	const sid = await resolveMcpToken(env.SESSION_SECRET, token);
	if (sid === null) {
		return mcpJson(jsonRpcError(null, -32001, "invalid or expired MCP capability token"), 401);
	}

	let raw: unknown;
	try {
		const parsed: unknown = JSON.parse(await request.text());
		raw = parsed;
	} catch {
		return mcpJson(jsonRpcError(null, -32700, "invalid JSON"), 400);
	}

	const rpc = decodeMcpRequest(raw);
	if (!rpc.ok) {
		return mcpJson(jsonRpcError(null, -32600, rpc.error), 400);
	}
	const req = rpc.value;
	const id: McpRequestId = req.id ?? null;

	if (req.method === "notifications/initialized") {
		return new Response(null, { status: 202, headers: CORS_HEADERS });
	}
	if (req.method === "initialize") {
		return mcpJson(jsonRpcResult(id, { protocolVersion: MCP_PROTOCOL_VERSION, capabilities: { tools: {} }, serverInfo: MCP_SERVER_INFO }));
	}
	if (req.method === "ping") {
		return mcpJson(jsonRpcResult(id, {}));
	}
	if (req.method === "tools/list") {
		return mcpJson(jsonRpcResult(id, { tools: MCP_TOOLS }));
	}
	if (req.method === "tools/call") {
		const name = typeof req.params.name === "string" ? req.params.name : "";
		if (name === "") {
			return mcpJson(jsonRpcError(id, -32602, "tools/call requires a string tool name"));
		}
		return mcpJson(await dispatchTool(id, name, req.params.arguments, env, sid));
	}
	return mcpJson(jsonRpcError(id, -32601, `method not found: ${req.method}`));
}

async function dispatchTool(id: McpRequestId, name: string, args: unknown, env: Env, sid: SessionId): Promise<unknown> {
	const sandbox = triage(env, sid);

	if (name === "search_runbooks") {
		const parsed = decodeSearchRunbooksArgs(args);
		if (!parsed.ok) return jsonRpcResult(id, mcpToolResult({ error: parsed.error }, true));
		const { query, kind, limit } = parsed.value;
		const hits = await sandbox.search(query, limit, kind);
		return jsonRpcResult(id, mcpToolResult({ query, kind, count: hits.length, results: hits }));
	}
	if (name === "inspect_incident") {
		const [state, knownErrors] = await Promise.all([sandbox.state(), sandbox.knownErrors()]);
		return jsonRpcResult(
			id,
			mcpToolResult({
				health: state.health,
				docCount: state.docCount,
				byKind: state.byKind,
				killSwitch: state.killSwitch,
				autoTriage: state.autoTriage,
				recentLogs: state.logs.slice(-20),
				knownErrors,
			}),
		);
	}
	if (name === "list_waiting_runs") {
		return jsonRpcResult(id, mcpToolResult({ waitingRuns: await waitingRuns(env, sid) }));
	}
	if (name === "get_run_details") {
		const parsed = decodeGetRunArgs(args);
		if (!parsed.ok) return jsonRpcResult(id, mcpToolResult({ error: parsed.error }, true));
		const run = await viewRun(env, sid, parsed.value.runId);
		if (run === null) return jsonRpcResult(id, mcpToolResult({ error: `unknown remediation: ${parsed.value.runId}` }, true));
		return jsonRpcResult(id, mcpToolResult(run));
	}
	if (name === "approve_run") {
		const parsed = decodeApproveRunArgs(args);
		if (!parsed.ok) return jsonRpcResult(id, mcpToolResult({ error: parsed.error }, true));
		const limited = await admit(env.WRITE_LIMITER, sid, "changes");
		if (!limited.admitted) return jsonRpcResult(id, mcpToolResult({ error: "rate limited" }, true));
		const res = await sendApproval(env, sid, parsed.value.runId, { approved: parsed.value.approved, by: parsed.value.by });
		return jsonRpcResult(
			id,
			mcpToolResult(res.ok ? { ok: true, runId: parsed.value.runId, answer: res.answer } : { ok: false, error: res.error }, !res.ok),
		);
	}
	return jsonRpcError(id, -32602, `unknown tool: ${name}`);
}
