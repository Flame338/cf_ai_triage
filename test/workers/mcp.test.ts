import { SELF, env, introspectWorkflowInstance } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import type { DiagnoseOutcome } from "../../src/core/diagnosis";
import { MCP_PROTOCOL_VERSION, MCP_SERVER_INFO } from "../../src/core/mcp";
import { createRun, sandbox, sessionId, SID, visit } from "./session";

const BASE = "https://triage.test";
const SID_B = sessionId("00000000-0000-4000-8000-000000000002");

function post(path: string, body?: unknown, sid = SID): Promise<Response> {
	return visit(`${BASE}${path}`, { method: "POST", body: body === undefined ? undefined : JSON.stringify(body) }, sid);
}

async function mcpConfig(sid = SID) {
	const res = await visit(`${BASE}/api/mcp/config`, undefined, sid);
	expect(res.status).toBe(200);
	return (await res.json()) as {
		url: string;
		serverName: string;
		protocolVersion: string;
		tools: { name: string; description: string }[];
	};
}

async function mcpPost(url: string, body: unknown) {
	const res = await SELF.fetch(url, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: typeof body === "string" ? body : JSON.stringify(body),
	});
	expect(res.headers.get("Set-Cookie")).toBeNull();
	return res;
}

const rollbackProposal: DiagnoseOutcome = {
	status: "proposed",
	diagnosis: {
		actionId: "rollback_last_deploy",
		confidence: 0.99,
		summary: "Users see errors.",
		rootCause: "A test fault.",
		rationale: "Scripted for MCP test.",
	},
	attempts: 1,
	neurons: 0,
};

describe("MCP Streamable HTTP server", () => {
	beforeEach(async () => {
		expect((await post("/api/kill-switch", { enabled: false })).status).toBe(200);
		expect((await post("/api/reset")).status).toBe(200);
		await sandbox().forgetKnownErrors();
	});

	it("mints a deterministic opaque capability URL without leaking raw sid", async () => {
		const first = await mcpConfig();
		const second = await mcpConfig();
		expect(first.url).toBe(second.url);
		expect(first.url.startsWith(`${BASE}/mcp/`)).toBe(true);
		expect(first.url).not.toContain(SID);
		expect(first.serverName).toBe(MCP_SERVER_INFO.name);
		expect(first.protocolVersion).toBe(MCP_PROTOCOL_VERSION);
		expect(first.tools.map((t) => t.name)).toEqual([
			"search_runbooks",
			"inspect_incident",
			"list_waiting_runs",
			"get_run_details",
			"approve_run",
		]);
	});

	it("rejects tampered tokens, handles CORS/DELETE/405, and serves protocol handshake and tools", async () => {
		const { url } = await mcpConfig();
		const tampered = `${url.slice(0, -1)}${url.endsWith("A") ? "B" : "A"}`;

		const unauthorized = await mcpPost(tampered, { jsonrpc: "2.0", id: 1, method: "initialize" });
		expect(unauthorized.status).toBe(401);
		expect(await unauthorized.json()).toMatchObject({ error: { code: -32001 } });

		const optionsRes = await SELF.fetch(url, { method: "OPTIONS" });
		expect(optionsRes.status).toBe(204);
		expect(optionsRes.headers.get("Access-Control-Allow-Origin")).toBe("*");

		const deleteRes = await SELF.fetch(url, { method: "DELETE" });
		expect(deleteRes.status).toBe(204);

		const getRes = await SELF.fetch(url, { method: "GET" });
		expect(getRes.status).toBe(405);
		expect(getRes.headers.get("Allow")).toBe("POST, DELETE, OPTIONS");

		const badJson = await mcpPost(url, "{not-json");
		expect(badJson.status).toBe(400);
		expect(await badJson.json()).toMatchObject({ error: { code: -32700 } });

		const initRes = await mcpPost(url, { jsonrpc: "2.0", id: 1, method: "initialize" });
		expect(initRes.status).toBe(200);
		expect(await initRes.json()).toEqual({
			jsonrpc: "2.0",
			id: 1,
			result: {
				protocolVersion: MCP_PROTOCOL_VERSION,
				capabilities: { tools: {} },
				serverInfo: MCP_SERVER_INFO,
			},
		});

		const notifRes = await mcpPost(url, { jsonrpc: "2.0", method: "notifications/initialized" });
		expect(notifRes.status).toBe(202);

		const listRes = await mcpPost(url, { jsonrpc: "2.0", id: 2, method: "tools/list" });
		expect(listRes.status).toBe(200);
		const listBody = (await listRes.json()) as { result: { tools: { name: string }[] } };
		expect(listBody.result.tools.map((t) => t.name)).toContain("approve_run");

		const searchRes = await mcpPost(url, {
			jsonrpc: "2.0",
			id: 3,
			method: "tools/call",
			params: { name: "search_runbooks", arguments: { query: "pgbouncer", kind: "runbook", limit: 3 } },
		});
		expect(searchRes.status).toBe(200);
		const searchBody = (await searchRes.json()) as {
			result: { isError: boolean; structuredContent: { count: number; results: { id: string }[] } };
		};
		expect(searchBody.result.isError).toBe(false);
		expect(searchBody.result.structuredContent.count).toBeGreaterThan(0);

		const inspectRes = await mcpPost(url, {
			jsonrpc: "2.0",
			id: 4,
			method: "tools/call",
			params: { name: "inspect_incident", arguments: {} },
		});
		expect(inspectRes.status).toBe(200);
		const inspectBody = (await inspectRes.json()) as {
			result: { isError: boolean; structuredContent: { health: { status: string }; recentLogs: unknown[] } };
		};
		expect(inspectBody.result.isError).toBe(false);
		expect(inspectBody.result.structuredContent.health.status).toBe("HEALTHY");
		expect(Array.isArray(inspectBody.result.structuredContent.recentLogs)).toBe(true);
	});

	it("lists waiting runs, inspects run details, enforces confirm: true, records mcp:<client>, and isolates sandboxes", async () => {
		const { url } = await mcpConfig(SID);
		const { url: urlB } = await mcpConfig(SID_B);

		expect((await post("/api/chaos/oom_memory_leak")).status).toBe(200);
		await using instance = await introspectWorkflowInstance(env.REMEDIATION_WORKFLOW, "mcp-approve-1");
		await instance.modify(async (m) => {
			await m.disableRetryDelays();
			await m.disableSleeps();
			await m.mockStepResult({ name: "llama-diagnose" }, rollbackProposal);
		});
		await createRun({ id: "mcp-approve-1", params: {} });
		await instance.waitForStepResult({ name: "decide-approval" });

		const waitingRes = await mcpPost(url, {
			jsonrpc: "2.0",
			id: 10,
			method: "tools/call",
			params: { name: "list_waiting_runs", arguments: {} },
		});
		const waitingBody = (await waitingRes.json()) as {
			result: { structuredContent: { waitingRuns: { id: string }[] } };
		};
		expect(waitingBody.result.structuredContent.waitingRuns.some((r) => r.id === "mcp-approve-1")).toBe(true);

		const detailsRes = await mcpPost(url, {
			jsonrpc: "2.0",
			id: 11,
			method: "tools/call",
			params: { name: "get_run_details", arguments: { runId: "mcp-approve-1" } },
		});
		const detailsBody = (await detailsRes.json()) as {
			result: { isError: boolean; structuredContent: { id: string; awaitingApproval: boolean } };
		};
		expect(detailsBody.result.isError).toBe(false);
		expect(detailsBody.result.structuredContent).toMatchObject({ id: "mcp-approve-1", awaitingApproval: true });

		// Sandbox B cannot inspect or approve sandbox A's run.
		const crossViewRes = await mcpPost(urlB, {
			jsonrpc: "2.0",
			id: 12,
			method: "tools/call",
			params: { name: "get_run_details", arguments: { runId: "mcp-approve-1" } },
		});
		const crossViewBody = (await crossViewRes.json()) as { result: { isError: boolean } };
		expect(crossViewBody.result.isError).toBe(true);

		const crossApproveRes = await mcpPost(urlB, {
			jsonrpc: "2.0",
			id: 13,
			method: "tools/call",
			params: { name: "approve_run", arguments: { runId: "mcp-approve-1", approved: true, confirm: true, client: "evil" } },
		});
		const crossApproveBody = (await crossApproveRes.json()) as { result: { isError: boolean } };
		expect(crossApproveBody.result.isError).toBe(true);

		// Missing confirm: true fails safely without approving.
		const unconfirmedRes = await mcpPost(url, {
			jsonrpc: "2.0",
			id: 14,
			method: "tools/call",
			params: { name: "approve_run", arguments: { runId: "mcp-approve-1", approved: true, confirm: false, client: "claude-code" } },
		});
		const unconfirmedBody = (await unconfirmedRes.json()) as {
			result: { isError: boolean; structuredContent: { error: string } };
		};
		expect(unconfirmedBody.result.isError).toBe(true);
		expect(unconfirmedBody.result.structuredContent.error).toContain("confirm: true");

		// Confirmed approval succeeds and records mcp:claude-code in guard checks.
		const approveRes = await mcpPost(url, {
			jsonrpc: "2.0",
			id: 15,
			method: "tools/call",
			params: { name: "approve_run", arguments: { runId: "mcp-approve-1", approved: true, confirm: true, client: "claude-code" } },
		});
		const approveBody = (await approveRes.json()) as {
			result: { isError: boolean; structuredContent: { ok: boolean; answer: { approved: boolean; by: string } } };
		};
		expect(approveBody.result.isError).toBe(false);
		expect(approveBody.result.structuredContent).toMatchObject({
			ok: true,
			answer: { approved: true, by: "mcp:claude-code" },
		});

		await instance.waitForStatus("complete");
		const checks = await sandbox().guardChecks("mcp-approve-1");
		expect(checks).toContainEqual(
			expect.objectContaining({
				phase: "approval",
				name: "human_approval",
				passed: true,
				detail: expect.stringContaining("mcp:claude-code"),
			}),
		);
	});
});
