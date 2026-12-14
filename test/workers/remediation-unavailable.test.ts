import { env } from "cloudflare:test";
import { expect, it } from "vitest";
import { createHandler } from "../../src/index";
import { signed } from "./session";

it("answers 503 with a reason when the Workflow cannot be created, as on a Worker preview", async () => {
	const missing = {
		create: async () => {
			throw new Error("workflow.not_found");
		},
		get: async () => {
			throw new Error("workflow.not_found");
		},
	};
	const handler = createHandler(() => async () => "unused");
	const res = await handler.fetch(await signed("https://triage.test/api/remediations", { method: "POST" }), { ...env, REMEDIATION_WORKFLOW: missing } as unknown as Env);
	expect(res.status).toBe(503);
	expect(((await res.json()) as { error: string }).error).toMatch(/previews cannot create one/);
});
