import { WorkerEntrypoint } from "cloudflare:workers";
import { UPSTREAM_SERVICE, type DiscountsApi, type UpstreamBreak, type UpstreamDiscountQuote, type UpstreamHealth, type UpstreamReset } from "../../src/core/target-api";
import type { DiscountsObject } from "./object";

export { DiscountsObject } from "./object";

export interface DiscountsEnv {
	DISCOUNTS_OBJECTS: DurableObjectNamespace<DiscountsObject>;
}

const SANDBOX_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** Internal upstream discounts Worker reached by cf-ai-triage-target through its DISCOUNTS service binding. */
export default class DiscountsEntrypoint extends WorkerEntrypoint<DiscountsEnv> implements DiscountsApi {
	async fetch(request: Request): Promise<Response> {
		const url = new URL(request.url);
		if (request.method === "GET" && url.pathname === "/health") {
			return Response.json({ service: UPSTREAM_SERVICE, status: "ok" });
		}
		return Response.json({ error: "not found" }, { status: 404 });
	}

	async quote(sandbox: string, sku: string): Promise<UpstreamDiscountQuote> {
		const started = Date.now();
		const result = await this.object(sandbox).quote(sku);
		const latencyMs = Math.max(0, Date.now() - started);
		return { ...result, latencyMs };
	}

	async break(sandbox: string, fence: number): Promise<UpstreamBreak> {
		return this.object(sandbox).break(fence);
	}

	async reset(sandbox: string, fence: number): Promise<UpstreamReset> {
		return this.object(sandbox).reset(fence);
	}

	async health(sandbox: string): Promise<UpstreamHealth> {
		return this.object(sandbox).health();
	}

	private object(sandbox: string) {
		if (!SANDBOX_ID.test(sandbox)) throw new TypeError("sandbox must be a session id");
		return this.env.DISCOUNTS_OBJECTS.getByName(`sandbox:${sandbox}`);
	}
}
