import { env, introspectWorkflowInstance } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import type { DiagnoseOutcome } from "../../src/core/diagnosis";
import { CUSTOM_RUNBOOK_PREFIX, MAX_CUSTOM_RUNBOOKS, type TemplatePreview } from "../../src/core/playground";
import type { Document } from "../../src/core/seed";
import type { ChaosResult, SearchHit } from "../../src/core/console";
import type { RemediationResult } from "../../src/index";
import { createRun, sandbox, visit } from "./session";

const BASE = "https://triage.test";

async function req(method: string, path: string, body?: unknown): Promise<Response> {
	return visit(`${BASE}${path}`, {
		method,
		body: body === undefined ? undefined : JSON.stringify(body),
		...(body === undefined ? {} : { headers: { "content-type": "application/json" } }),
	});
}

describe("Editable runbooks and custom incident playground", () => {
	beforeEach(async () => {
		expect((await req("POST", "/api/kill-switch", { enabled: false })).status).toBe(200);
		expect((await req("POST", "/api/reset")).status).toBe(200);
		expect((await req("DELETE", "/api/known-errors")).status).toBe(200);
		expect((await req("DELETE", "/api/runbooks")).status).toBe(200);
	});

	it("creates, updates, searches, enforces quota on, and deletes custom runbooks", async () => {
		const initial = (await (await req("GET", "/api/runbooks")).json()) as { runbooks: Document[] };
		expect(initial.runbooks.length).toBeGreaterThanOrEqual(8);

		const createdRes = await req("POST", "/api/runbooks", {
			title: "Quantum Flux Stall",
			body: "When quantumfluxcapacitor stalls, drain queue and run rollback_last_deploy.",
			failureType: null,
		});
		expect(createdRes.status).toBe(201);
		const { runbook } = (await createdRes.json()) as { runbook: Document };
		expect(runbook.id.startsWith(CUSTOM_RUNBOOK_PREFIX)).toBe(true);

		const hit1 = (await (await req("GET", "/api/search?q=quantumfluxcapacitor&kind=runbook")).json()) as { results: SearchHit[] };
		expect(hit1.results.map((r) => r.id)).toContain(runbook.id);

		const updatedRes = await req("PUT", `/api/runbooks/${runbook.id}`, {
			title: "Quantum Flux Stall v2",
			body: "Updated guidance: hyperdrivebuffer overflow requires rollback_last_deploy.",
			failureType: "db_pool_exhaustion",
		});
		expect(updatedRes.status).toBe(200);
		const updated = ((await updatedRes.json()) as { runbook: Document }).runbook;
		expect(updated.title).toBe("Quantum Flux Stall v2");
		expect(updated.failureType).toBe("db_pool_exhaustion");

		const oldHit = (await (await req("GET", "/api/search?q=quantumfluxcapacitor&kind=runbook")).json()) as { results: SearchHit[] };
		expect(oldHit.results.map((r) => r.id)).not.toContain(runbook.id);
		const newHit = (await (await req("GET", "/api/search?q=hyperdrivebuffer&kind=runbook")).json()) as { results: SearchHit[] };
		expect(newHit.results.map((r) => r.id)).toContain(runbook.id);

		// Seeded runbooks cannot be modified or deleted; unknown custom IDs return 404.
		expect((await req("PUT", "/api/runbooks/rb-db-pool-exhaustion", { title: "X", body: "Y" })).status).toBe(400);
		expect((await req("DELETE", "/api/runbooks/rb-db-pool-exhaustion")).status).toBe(400);
		expect((await req("PUT", "/api/runbooks/rb-custom-missing", { title: "X", body: "Y" })).status).toBe(404);
		expect((await req("DELETE", "/api/runbooks/rb-custom-missing")).status).toBe(404);

		// Quota: 1 already exists, create 9 more, then 11th returns 409.
		for (let i = 2; i <= MAX_CUSTOM_RUNBOOKS; i++) {
			const res = await req("POST", "/api/runbooks", { title: `Extra ${i}`, body: `Body ${i}` });
			expect(res.status).toBe(201);
		}
		const overQuota = await req("POST", "/api/runbooks", { title: "Overflow", body: "Too many" });
		expect(overQuota.status).toBe(409);

		const delOne = await req("DELETE", `/api/runbooks/${runbook.id}`);
		expect(delOne.status).toBe(200);
		expect(((await (await req("GET", "/api/search?q=hyperdrivebuffer&kind=runbook")).json()) as { results: SearchHit[] }).results).toHaveLength(0);

		const cleared = (await (await req("DELETE", "/api/runbooks")).json()) as { deleted: number };
		expect(cleared.deleted).toBe(MAX_CUSTOM_RUNBOOKS - 1);
	});

	it("previews templates, injects a custom burst, cites a custom runbook in remediation, and matches KEDB afterward", async () => {
		const rbRes = await req("POST", "/api/runbooks", {
			title: "ZephyrMesh Circuit Stall",
			body: "If zephyrmesh queue stalls with timeout calling shard, invoke rollback_last_deploy immediately.",
			failureType: null,
		});
		expect(rbRes.status).toBe(201);
		const { runbook } = (await rbRes.json()) as { runbook: Document };

		const burstInput = {
			service: "zephyr-api",
			failureType: null,
			lines: [
				"2026-12-18T12:00:00.000Z ERROR zephyrmesh queue stall timeout after 15000ms calling 10.0.4.12:8080",
				"2026-12-18T12:00:02.000Z ERROR zephyrmesh queue stall timeout after 18000ms calling 10.0.4.19:8080",
			],
		};

		const previewBefore = (await (await req("POST", "/api/playground/preview", burstInput)).json()) as TemplatePreview;
		expect(previewBefore.templates).toEqual(["ERROR zephyrmesh queue stall timeout after <*> calling <*>"]);
		expect(previewBefore.match.hit).toBe(false);

		const injectRes = await req("POST", "/api/playground/burst", burstInput);
		expect(injectRes.status).toBe(200);
		const injected = (await injectRes.json()) as Extract<ChaosResult, { ok: true }>;
		expect(injected.lines).toBe(2);
		expect(injected.state.health.status).toBe("DEGRADED");
		expect(injected.state.health.failureType).toBeNull();

		// Cannot inject another incident while already DEGRADED.
		expect((await req("POST", "/api/playground/burst", burstInput)).status).toBe(409);

		const stub = sandbox();
		const runId = "pg-custom-1";
		await using instance = await introspectWorkflowInstance(env.REMEDIATION_WORKFLOW, runId);
		const diagnosis: DiagnoseOutcome = {
			status: "proposed",
			diagnosis: {
				actionId: "rollback_last_deploy",
				confidence: 0.92,
				summary: "zephyr-api queue stalled calling downstream shard.",
				rootCause: "Custom burst matches ZephyrMesh Circuit Stall.",
				rationale: `Custom runbook recommends rollback_last_deploy [${runbook.id}].`,
			},
			attempts: 1,
			neurons: 42,
		};
		await instance.modify(async (m) => {
			await m.disableRetryDelays();
			await m.disableSleeps();
			await m.mockStepResult({ name: "llama-diagnose" }, diagnosis);
			await m.mockEvent({ type: "approval", payload: { approved: true, by: "playground-test" } });
		});
		await createRun({ id: runId, params: {} });
		await instance.waitForStatus("complete");
		const output = (await instance.getOutput()) as RemediationResult;
		expect(output.status).toBe("diagnosed");
		if (output.status !== "diagnosed") throw new Error("expected diagnosed result");
		expect(output.proposal.source).toBe("llama");
		if (output.proposal.source === "llama") {
			expect(output.proposal.evidence).toContain(runbook.id);
		}
		expect(output.verification).toMatchObject({ verdict: "verified", lines: 4, failing: 0, health: { status: "HEALTHY" } });
		expect((await stub.state()).health.status).toBe("HEALTHY");

		// Previewing the same burst now hits the newly learned KEDB entry.
		const previewAfter = (await (await req("POST", "/api/playground/preview", burstInput)).json()) as TemplatePreview;
		expect(previewAfter.match.hit).toBe(true);
	});
});
