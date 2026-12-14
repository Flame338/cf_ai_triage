import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { ownedInstance, sendApproval, startRun, viewRun } from "../../src/http/runs";
import { sessionId } from "./session";

const OWNER = sessionId("00000000-0000-4000-8000-0000000000d1");
const OTHER = sessionId("00000000-0000-4000-8000-0000000000d2");

describe("Runs module", () => {
	it("starts a run owned by the starting sandbox only", async () => {
		const started = await startRun(env, OWNER, { scenario: "heals" });
		if (!started.ok) throw new Error(started.error);

		expect(await ownedInstance(env, OWNER, started.id)).toMatchObject({ startedAtMs: expect.any(Number) });
		expect(await ownedInstance(env, OTHER, started.id)).toBeNull();
		expect(await viewRun(env, OTHER, started.id)).toBeNull();
		expect(await viewRun(env, OWNER, started.id)).toMatchObject({ id: started.id });
		expect(await sendApproval(env, OTHER, started.id, { approved: true, by: "intruder" })).toMatchObject({ ok: false, status: 404 });
		expect(await sendApproval(env, OWNER, started.id, { nonsense: true })).toMatchObject({ ok: false, status: 400 });
	});

	it("treats a run id the Workflows binding knows but the sandbox never recorded as unknown", async () => {
		await env.REMEDIATION_WORKFLOW.create({ id: "runs-unrecorded", params: { sandbox: OWNER } });
		expect(await ownedInstance(env, OWNER, "runs-unrecorded")).toBeNull();
	});
});
