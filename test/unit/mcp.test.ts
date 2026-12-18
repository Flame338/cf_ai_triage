import { describe, expect, it } from "vitest";
import { MAX_APPROVER_LENGTH, MAX_QUERY_LENGTH } from "../../src/core/boundaries";
import {
	decodeApproveRunArgs,
	decodeGetRunArgs,
	decodeMcpRequest,
	decodeSearchRunbooksArgs,
	jsonRpcError,
	jsonRpcResult,
	mcpToolResult,
} from "../../src/core/mcp";

describe("MCP protocol decoders and helpers", () => {
	it("decodes valid JSON-RPC requests and notifications", () => {
		expect(decodeMcpRequest({ jsonrpc: "2.0", id: 1, method: "initialize", params: { clientInfo: { name: "test" } } })).toEqual({
			ok: true,
			value: { id: 1, method: "initialize", params: { clientInfo: { name: "test" } } },
		});
		expect(decodeMcpRequest({ jsonrpc: "2.0", id: null, method: "ping" })).toEqual({
			ok: true,
			value: { id: null, method: "ping", params: {} },
		});
		expect(decodeMcpRequest({ jsonrpc: "2.0", method: "notifications/initialized" })).toEqual({
			ok: true,
			value: { method: "notifications/initialized", params: {} },
		});
	});

	it("rejects malformed JSON-RPC requests", () => {
		expect(decodeMcpRequest("nope").ok).toBe(false);
		expect(decodeMcpRequest({ jsonrpc: "1.0", id: 1, method: "ping" }).ok).toBe(false);
		expect(decodeMcpRequest({ jsonrpc: "2.0", id: 1, method: "   " }).ok).toBe(false);
		expect(decodeMcpRequest({ jsonrpc: "2.0", id: {}, method: "ping" }).ok).toBe(false);
		expect(decodeMcpRequest({ jsonrpc: "2.0", id: 1, method: "ping", params: [] }).ok).toBe(false);
	});

	it("decodes search_runbooks arguments with defaults and limit clamping", () => {
		expect(decodeSearchRunbooksArgs({ query: "  pgbouncer  " })).toEqual({
			ok: true,
			value: { query: "pgbouncer", kind: null, limit: 5 },
		});
		expect(decodeSearchRunbooksArgs({ query: "timeout", kind: "runbook", limit: 0 })).toEqual({
			ok: true,
			value: { query: "timeout", kind: "runbook", limit: 1 },
		});
		expect(decodeSearchRunbooksArgs({ query: "timeout", limit: 99 })).toEqual({
			ok: true,
			value: { query: "timeout", kind: null, limit: 20 },
		});
		expect(decodeSearchRunbooksArgs({ query: "" }).ok).toBe(false);
		expect(decodeSearchRunbooksArgs({ query: "x".repeat(MAX_QUERY_LENGTH + 1) }).ok).toBe(false);
		expect(decodeSearchRunbooksArgs({ query: "ok", kind: "wiki" }).ok).toBe(false);
		expect(decodeSearchRunbooksArgs({ query: "ok", limit: 2.5 }).ok).toBe(false);
	});

	it("decodes get_run_details arguments", () => {
		expect(decodeGetRunArgs({ runId: "  run-123  " })).toEqual({ ok: true, value: { runId: "run-123" } });
		expect(decodeGetRunArgs({ runId: "" }).ok).toBe(false);
		expect(decodeGetRunArgs(null).ok).toBe(false);
	});

	it("enforces confirm: true and sanitizes mcp:<client> in approve_run", () => {
		const missingConfirm = decodeApproveRunArgs({ runId: "run-1", approved: true });
		expect(missingConfirm).toEqual({
			ok: false,
			error: "approve_run requires confirm: true to apply or reject a remediation",
		});
		expect(decodeApproveRunArgs({ runId: "run-1", approved: true, confirm: false }).ok).toBe(false);

		expect(decodeApproveRunArgs({ runId: "run-1", approved: true, confirm: true, client: "  claude code!  " })).toEqual({
			ok: true,
			value: { runId: "run-1", approved: true, by: "mcp:claude-code-" },
		});
		expect(decodeApproveRunArgs({ runId: "run-1", approved: false, confirm: true })).toEqual({
			ok: true,
			value: { runId: "run-1", approved: false, by: "mcp:client" },
		});
		const longClient = "a".repeat(MAX_APPROVER_LENGTH * 2);
		const truncated = decodeApproveRunArgs({ runId: "run-1", approved: true, confirm: true, client: longClient });
		expect(truncated.ok).toBe(true);
		if (truncated.ok) {
			expect(truncated.value.by.startsWith("mcp:")).toBe(true);
			expect(truncated.value.by.length).toBe(MAX_APPROVER_LENGTH);
		}
		expect(decodeApproveRunArgs({ runId: "run-1", approved: true, confirm: true, client: 42 }).ok).toBe(false);
	});

	it("formats JSON-RPC and MCP tool envelopes", () => {
		expect(jsonRpcResult("req-1", { ok: true })).toEqual({ jsonrpc: "2.0", id: "req-1", result: { ok: true } });
		expect(jsonRpcError(2, -32601, "method not found")).toEqual({
			jsonrpc: "2.0",
			id: 2,
			error: { code: -32601, message: "method not found" },
		});
		expect(mcpToolResult({ count: 1 })).toEqual({
			content: [{ type: "text", text: '{\n  "count": 1\n}' }],
			structuredContent: { count: 1 },
			isError: false,
		});
		expect(mcpToolResult({ error: "bad" }, true).isError).toBe(true);
	});
});
