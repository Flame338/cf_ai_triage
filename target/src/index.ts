import { WorkerEntrypoint } from "cloudflare:workers";
import { SANDBOX_HEADER, type TargetApi, type TargetError, type TargetRollback, type TargetStats } from "../../src/core/target-api";
import { quote, type PricingConfig } from "./pricing";

import type { TargetObject } from "./object";

export { TargetObject } from "./object";

/** Spelled out rather than taken from the generated Env, because Triage type-checks this class through its TARGET binding. */
export interface TargetEnv {
	TARGET_OBJECTS: DurableObjectNamespace<TargetObject>;
}

const SANDBOX_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** A tiny checkout API. Its only caller is Triage, over a service binding, which names the visitor's sandbox on every call. */
export default class TargetEntrypoint extends WorkerEntrypoint<TargetEnv> implements TargetApi {
	async fetch(request: Request): Promise<Response> {
		const sandbox = request.headers.get(SANDBOX_HEADER);
		if (sandbox === null || !SANDBOX_ID.test(sandbox)) return Response.json({ error: `${SANDBOX_HEADER} must name a sandbox` }, { status: 400 });
		const url = new URL(request.url);
		const route = `${request.method} ${url.pathname}`;
		const target = this.object(sandbox);
		let configVersion = 0;
		try {
			if (route !== "GET /price") {
				await target.record(404, null);
				return Response.json({ error: "not found" }, { status: 404 });
			}
			const active = await target.activeConfig();
			configVersion = active.version;
			const config: PricingConfig = JSON.parse(active.config);
			const priced = quote(config, url.searchParams.get("sku") ?? "", Number(url.searchParams.get("qty") ?? "1"));
			await target.record(priced === null ? 400 : 200, null);
			return priced === null ? Response.json({ error: "unknown sku or bad qty" }, { status: 400 }) : Response.json(priced);
		} catch (error) {
			const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
			await target.record(500, { route, message, configVersion }).catch(() => undefined);
			return Response.json({ error: "internal error" }, { status: 500 });
		}
	}

	async deploy(sandbox: string, version: number): Promise<{ version: number; atMs: number }> {
		return this.object(sandbox).deploy(version);
	}

	async rollback(sandbox: string, key: string): Promise<TargetRollback> {
		return this.object(sandbox).rollback(key);
	}

	async recentErrors(sandbox: string, sinceMs: number): Promise<TargetError[]> {
		return this.object(sandbox).recentErrors(sinceMs);
	}

	async stats(sandbox: string, sinceMs: number): Promise<TargetStats> {
		return this.object(sandbox).stats(sinceMs);
	}

	private object(sandbox: string) {
		if (!SANDBOX_ID.test(sandbox)) throw new TypeError("sandbox must be a session id");
		return this.env.TARGET_OBJECTS.getByName(`sandbox:${sandbox}`);
	}
}
