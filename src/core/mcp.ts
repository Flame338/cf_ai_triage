import { MAX_APPROVER_LENGTH, MAX_QUERY_LENGTH, isKind, isRecord, type ParseResult } from "./boundaries";
import { KINDS, type Kind } from "./seed";

export const MCP_PROTOCOL_VERSION = "2025-03-26";
export const MCP_SERVER_INFO = { name: "cf-ai-triage", version: "1.0.0" } as const;

const DEFAULT_SEARCH_LIMIT = 5;
const MAX_SEARCH_LIMIT = 20;

export interface McpToolDefinition {
	name: string;
	description: string;
	inputSchema: Record<string, unknown>;
}

export const MCP_TOOLS: readonly McpToolDefinition[] = [
	{
		name: "search_runbooks",
		description: "Search this sandbox's LuxCore full-text index across runbooks, postmortems, and incident logs.",
		inputSchema: {
			type: "object",
			properties: {
				query: { type: "string", description: "Search query text." },
				kind: { type: "string", enum: [...KINDS], description: "Optional document kind filter." },
				limit: { type: "integer", minimum: 1, maximum: MAX_SEARCH_LIMIT, description: "Max hits to return (1-20, default 5)." },
			},
			required: ["query"],
			additionalProperties: false,
		},
	},
	{
		name: "inspect_incident",
		description: "Inspect current sandbox health, document counts, kill switch, auto-triage state, recent logs, and known errors.",
		inputSchema: {
			type: "object",
			properties: {},
			additionalProperties: false,
		},
	},
	{
		name: "list_waiting_runs",
		description: "List remediation runs currently paused awaiting human approval.",
		inputSchema: {
			type: "object",
			properties: {},
			additionalProperties: false,
		},
	},
	{
		name: "get_run_details",
		description: "Get full stages, proposal, guard checks, action diff, and status for a remediation run.",
		inputSchema: {
			type: "object",
			properties: {
				runId: { type: "string", description: "Remediation workflow run ID." },
			},
			required: ["runId"],
			additionalProperties: false,
		},
	},
	{
		name: "approve_run",
		description: "Approve or reject a waiting remediation run. Requires explicit confirm: true and records mcp:<client> in the audit trail.",
		inputSchema: {
			type: "object",
			properties: {
				runId: { type: "string", description: "Remediation workflow run ID." },
				approved: { type: "boolean", description: "True to approve and apply the action; false to reject." },
				confirm: { type: "boolean", description: "Must be true to confirm sending the approval decision." },
				client: { type: "string", description: "Calling MCP client identifier recorded as mcp:<client>." },
			},
			required: ["runId", "approved", "confirm"],
			additionalProperties: false,
		},
	},
];

export type McpRequestId = string | number | null;

export interface McpRpcRequest {
	id?: McpRequestId;
	method: string;
	params: Record<string, unknown>;
}

function isValidRequestId(value: unknown): value is McpRequestId {
	return value === null || typeof value === "string" || (typeof value === "number" && Number.isFinite(value));
}

export function decodeMcpRequest(value: unknown): ParseResult<McpRpcRequest> {
	if (!isRecord(value)) return { ok: false, error: "expected a JSON-RPC object" };
	if (value.jsonrpc !== "2.0") return { ok: false, error: 'jsonrpc must be "2.0"' };
	if (typeof value.method !== "string" || value.method.trim() === "") {
		return { ok: false, error: "method must be a non-empty string" };
	}
	if (value.params !== undefined && !isRecord(value.params)) {
		return { ok: false, error: "params must be a JSON object" };
	}
	const params = value.params ?? {};
	if (!("id" in value) || value.id === undefined) {
		return { ok: true, value: { method: value.method, params } };
	}
	const rawId = value.id;
	if (!isValidRequestId(rawId)) {
		return { ok: false, error: "id must be a string, finite number, or null" };
	}
	return { ok: true, value: { id: rawId, method: value.method, params } };
}

export function decodeSearchRunbooksArgs(args: unknown): ParseResult<{ query: string; kind: Kind | null; limit: number }> {
	if (!isRecord(args)) return { ok: false, error: "arguments must be a JSON object" };
	const query = typeof args.query === "string" ? args.query.trim() : "";
	if (query === "") return { ok: false, error: "query must be a non-empty string" };
	if (query.length > MAX_QUERY_LENGTH) return { ok: false, error: `query is longer than ${MAX_QUERY_LENGTH} characters` };

	let kind: Kind | null = null;
	if (args.kind !== undefined && args.kind !== null) {
		if (!isKind(args.kind)) return { ok: false, error: `kind must be one of ${KINDS.join(", ")}` };
		kind = args.kind;
	}

	let limit = DEFAULT_SEARCH_LIMIT;
	if (args.limit !== undefined) {
		if (typeof args.limit !== "number" || !Number.isInteger(args.limit)) {
			return { ok: false, error: `limit must be an integer from 1 to ${MAX_SEARCH_LIMIT}` };
		}
		limit = Math.min(MAX_SEARCH_LIMIT, Math.max(1, args.limit));
	}

	return { ok: true, value: { query, kind, limit } };
}

export function decodeGetRunArgs(args: unknown): ParseResult<{ runId: string }> {
	if (!isRecord(args)) return { ok: false, error: "arguments must be a JSON object" };
	const runId = typeof args.runId === "string" ? args.runId.trim() : "";
	if (runId === "") return { ok: false, error: "runId must be a non-empty string" };
	return { ok: true, value: { runId } };
}

export function decodeApproveRunArgs(args: unknown): ParseResult<{ runId: string; approved: boolean; by: string }> {
	if (!isRecord(args)) return { ok: false, error: "arguments must be a JSON object" };
	const runId = typeof args.runId === "string" ? args.runId.trim() : "";
	if (runId === "") return { ok: false, error: "runId must be a non-empty string" };
	if (typeof args.approved !== "boolean") return { ok: false, error: "approved must be a boolean" };
	if (args.confirm !== true) {
		return { ok: false, error: "approve_run requires confirm: true to apply or reject a remediation" };
	}
	if (args.client !== undefined && typeof args.client !== "string") {
		return { ok: false, error: "client must be a string" };
	}
	const sanitized = typeof args.client === "string" ? args.client.trim().replace(/[^a-zA-Z0-9._-]/g, "-") : "";
	const by = `mcp:${sanitized === "" ? "client" : sanitized}`.slice(0, MAX_APPROVER_LENGTH);
	return { ok: true, value: { runId, approved: args.approved, by } };
}

export function jsonRpcResult(id: McpRequestId, result: unknown) {
	return { jsonrpc: "2.0", id, result };
}

export function jsonRpcError(id: McpRequestId, code: number, message: string) {
	return { jsonrpc: "2.0", id, error: { code, message } };
}

export function mcpToolResult(data: unknown, isError = false) {
	return {
		content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
		structuredContent: data,
		isError,
	};
}
