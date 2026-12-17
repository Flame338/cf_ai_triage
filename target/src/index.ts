import { WorkerEntrypoint } from "cloudflare:workers";
import {
	CAPABILITY_TOKEN,
	priceRequest,
	TARGET_HEADERS,
	UPSTREAM_SERVICE,
	type DiscountsApi,
	type PricingMode,
	type RequestSource,
	type TargetApi,
	type TargetCachePoison,
	type TargetCachePurge,
	type TargetCircuitBreaker,
	type TargetDeploy,
	type TargetError,
	type TargetRequest,
	type TargetReset,
	type TargetRollback,
	type TargetStats,
	type TargetUpstreamBreak,
} from "../../src/core/target-api";
import { FALLBACK_DISCOUNT, parseCachedPrice, quote, quoteFromCache, serializeCachedPrice, trustPushedConfig } from "./pricing";

import type { TargetObject } from "./object";

export { TargetObject } from "./object";

/** Spelled out rather than taken from the generated Env, because Triage type-checks this class through its TARGET binding. */
export interface TargetEnv {
	TARGET_OBJECTS: DurableObjectNamespace<TargetObject>;
	DISCOUNTS: DiscountsApi;
	PUBLIC_LIMITER: RateLimit;
	CF_VERSION_METADATA?: WorkerVersionMetadata;
}

const SANDBOX_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const CAPABILITY_ROUTE = /^\/p\/([^/]+)(\/[^/]*)$/;
const STACK_LINES = 8;

const CORS = {
	"Access-Control-Allow-Origin": "*",
	"Access-Control-Allow-Methods": "GET, OPTIONS",
	"Access-Control-Expose-Headers": Object.values(TARGET_HEADERS).join(", "),
	"Access-Control-Max-Age": "86400",
};

/**
 * A tiny checkout API. Triage calls `handle` over its service binding, naming the visitor's sandbox. The public `fetch`
 * serves only capability URLs, `GET /p/<token>/price`, so a visitor can call their own sandbox's API from their browser.
 */
export default class TargetEntrypoint extends WorkerEntrypoint<TargetEnv> implements TargetApi {
	async fetch(request: Request): Promise<Response> {
		if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
		const url = new URL(request.url);
		const match = CAPABILITY_ROUTE.exec(url.pathname);
		const token = match?.[1] ?? "";
		if (request.method !== "GET" || match === null || !CAPABILITY_TOKEN.test(token)) return withCors(Response.json({ error: "not found" }, { status: 404 }));
		if (!(await this.env.PUBLIC_LIMITER.limit({ key: token })).success) return withCors(Response.json({ error: "too many requests" }, { status: 429 }));
		const sandbox = await this.env.TARGET_OBJECTS.getByName(`capability:${token}`).capabilitySandbox();
		if (sandbox === null) return withCors(Response.json({ error: "not found" }, { status: 404 }));
		return withCors(await this.serve(sandbox, "GET", match[2], url.searchParams, "public"));
	}

	async handle(sandbox: string, request: Request): Promise<Response> {
		const url = new URL(request.url);
		return this.serve(sandbox, request.method, url.pathname, url.searchParams, "triage");
	}

	async runBurst(sandbox: string, count: number): Promise<void> {
		await Promise.all(
			Array.from({ length: count }, async (_, i) => {
				const request = priceRequest(i);
				const url = new URL(request.url);
				const response = await this.serve(sandbox, request.method, url.pathname, url.searchParams, "triage");
				await response.body?.cancel();
			}),
		);
	}

	async deploy(sandbox: string, version: number, fence: number): Promise<TargetDeploy> {
		return this.object(sandbox).deploy(version, fence);
	}

	async rollback(sandbox: string, key: string, fence: number): Promise<TargetRollback> {
		return this.object(sandbox).rollback(key, fence);
	}

	async poisonCache(sandbox: string, fence: number): Promise<TargetCachePoison> {
		return this.object(sandbox).poisonCache(fence);
	}

	async purgeCache(sandbox: string, key: string, fence: number): Promise<TargetCachePurge> {
		return this.object(sandbox).purgeCache(key, fence);
	}

	async breakUpstream(sandbox: string, fence: number): Promise<TargetUpstreamBreak> {
		const prepared = await this.object(sandbox).prepareUpstreamBreak(fence);
		if (prepared.status === "superseded") return { status: "superseded" };
		return this.env.DISCOUNTS.break(sandbox, fence);
	}

	async enableCircuitBreaker(sandbox: string, key: string, fence: number): Promise<TargetCircuitBreaker> {
		return this.object(sandbox).enableCircuitBreaker(key, fence);
	}

	async reset(sandbox: string, fence: number): Promise<TargetReset> {
		const reset = await this.object(sandbox).reset(fence);
		if (reset.status === "superseded") return reset;
		await this.env.DISCOUNTS.reset(sandbox, fence);
		return reset;
	}

	async recentErrors(sandbox: string, sinceMs: number): Promise<TargetError[]> {
		return this.object(sandbox).recentErrors(sinceMs);
	}

	async stats(sandbox: string, sinceMs: number): Promise<TargetStats> {
		return this.object(sandbox).stats(sinceMs);
	}

	async recentRequests(sandbox: string, sinceMs: number): Promise<TargetRequest[]> {
		return this.object(sandbox).recentRequests(sinceMs);
	}

	/** Makes or reads the sandbox's token, and renews the `capability:<token>` record that points back to it. */
	async capabilityToken(sandbox: string): Promise<string> {
		const token = await this.object(sandbox).capabilityToken();
		await this.env.TARGET_OBJECTS.getByName(`capability:${token}`).bindCapability(sandbox);
		return token;
	}

	/** Answers one request for a sandbox and records it, with what a caller needs to match the record to the response. */
	private async serve(sandbox: string, method: string, path: string, params: URLSearchParams, source: RequestSource): Promise<Response> {
		const target = this.object(sandbox);
		const requestId = crypto.randomUUID();
		const workerVersion = this.env.CF_VERSION_METADATA?.id ?? null;
		const route = `${method} ${path}`;
		const started = Date.now();
		let configVersion: number | null = null;
		let upstreamService: string | null = null;
		let upstreamStatus: number | null = null;
		let upstreamLatencyMs: number | null = null;
		let pricingMode: PricingMode | null = null;
		const finish = async (response: Response, error: { message: string; stack: string | null } | null) => {
			await target
				.record({
					requestId,
					route,
					status: response.status,
					latencyMs: Date.now() - started,
					configVersion,
					source,
					error,
					workerVersion,
					upstreamService,
					upstreamStatus,
					upstreamLatencyMs,
					pricingMode,
				})
				.catch(() => undefined);
			response.headers.set(TARGET_HEADERS.requestId, requestId);
			if (configVersion !== null) response.headers.set(TARGET_HEADERS.configVersion, String(configVersion));
			if (workerVersion !== null) response.headers.set(TARGET_HEADERS.workerVersion, workerVersion);
			if (pricingMode !== null) response.headers.set(TARGET_HEADERS.pricingMode, pricingMode);
			return response;
		};
		try {
			if (route !== "GET /price") return await finish(Response.json({ error: "not found" }, { status: 404 }), null);
			const sku = params.get("sku") ?? "";
			const qty = Number(params.get("qty") ?? "1");
			const state = await target.readPricingState(sku);
			configVersion = state.version;

			// Validate local price_cache or pushed pricing config first so local faults fail deterministically before calling upstream.
			const cached = state.cachedPayload !== null ? parseCachedPrice(sku, state.cachedPayload) : null;
			const config = cached === null ? trustPushedConfig(state.config) : null;
			const localPreview = cached !== null ? quoteFromCache(cached, sku, qty) : quote(config!, sku, qty);
			if (localPreview === null) return await finish(Response.json({ error: "unknown sku or bad qty" }, { status: 400 }), null);

			if (state.circuitBreakerOpen) {
				pricingMode = "fallback";
				const fallbackQuote = cached !== null ? quoteFromCache(cached, sku, qty, FALLBACK_DISCOUNT, true) : quote(config!, sku, qty, FALLBACK_DISCOUNT, true);
				return await finish(Response.json(fallbackQuote), null);
			}

			const upstreamStarted = Date.now();
			let upstream: Awaited<ReturnType<DiscountsApi["quote"]>>;
			try {
				upstream = await this.env.DISCOUNTS.quote(sandbox, sku);
			} catch (error) {
				upstreamService = UPSTREAM_SERVICE;
				upstreamStatus = 503;
				upstreamLatencyMs = Math.max(0, Date.now() - upstreamStarted);
				const detail = error instanceof Error ? error.message : String(error);
				const message = `UpstreamError: upstream ${UPSTREAM_SERVICE} returned 503 (${detail}) in ${upstreamLatencyMs}ms`;
				const stack = error instanceof Error && error.stack ? error.stack.split("\n").slice(0, STACK_LINES).join("\n") : null;
				return await finish(Response.json({ error: "bad gateway", upstream: UPSTREAM_SERVICE, upstreamStatus, upstreamLatencyMs, message, requestId }, { status: 502 }), { message, stack });
			}
			upstreamService = upstream.service;
			upstreamStatus = upstream.status;
			upstreamLatencyMs = Math.max(upstream.latencyMs, Date.now() - upstreamStarted);
			if (!upstream.ok) {
				const message = `UpstreamError: upstream ${upstream.service} returned ${upstream.status} (${upstream.error}) in ${upstreamLatencyMs}ms`;
				return await finish(
					Response.json({ error: "bad gateway", upstream: upstream.service, upstreamStatus: upstream.status, upstreamLatencyMs, message, requestId }, { status: 502 }),
					{ message, stack: null },
				);
			}

			pricingMode = "live";
			const priced = cached !== null ? quoteFromCache(cached, sku, qty, upstream.discount) : quote(config!, sku, qty, upstream.discount);
			if (config !== null) {
				const serialized = serializeCachedPrice(config, sku);
				if (serialized !== null) await target.putCachedPrice(sku, state.version, serialized).catch(() => undefined);
			}
			return await finish(Response.json(priced), null);
		} catch (error) {
			const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
			const stack = error instanceof Error && error.stack ? error.stack.split("\n").slice(0, STACK_LINES).join("\n") : null;
			return finish(Response.json({ error: "internal error", message, requestId }, { status: 500 }), { message, stack });
		}
	}

	private object(sandbox: string) {
		if (!SANDBOX_ID.test(sandbox)) throw new TypeError("sandbox must be a session id");
		return this.env.TARGET_OBJECTS.getByName(`sandbox:${sandbox}`);
	}
}

function withCors(response: Response): Response {
	for (const [name, value] of Object.entries(CORS)) response.headers.set(name, value);
	return response;
}
