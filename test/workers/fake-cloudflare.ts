import { RequestBudget } from "../../src/core/cloudflare-api";
import type { HttpDeps } from "../../src/remediation/cloudflare-target";

export const ACCOUNT = "acct-1";
export const TOKEN = "test-token-not-real";
export const SCRIPT = "orders-api";
export const ENV = { CLOUDFLARE_ACCOUNT_ID: ACCOUNT, CLOUDFLARE_API_TOKEN: TOKEN, REMEDIATION_TARGET_SCRIPT: SCRIPT };

interface FakeEvent {
	id: string;
	script: string;
	level: string;
	timestamp: number;
	/** When the event becomes queryable: real logs arrive after they are written. */
	arrivesAtMs: number;
}

export interface SeenRequest {
	method: string;
	url: string;
	authorization: string | null;
	body: unknown;
}

type Override = (request: SeenRequest) => Response | null;

/**
 * An in-memory stand-in for the two Cloudflare APIs the real target calls, with a clock the test moves.
 * It answers only what the adapter asks; anything else is a 404, so an unexpected call fails loudly.
 */
export class FakeCloudflare {
	now: number;
	readonly requests: SeenRequest[] = [];
	readonly slept: number[] = [];
	/** Newest first, one version at 100 percent each. */
	deployments: string[] = ["v2", "v1"];
	events: FakeEvent[] = [];
	private overrides: Override[] = [];

	constructor(nowMs: number) {
		this.now = nowMs;
	}

	deps(budget = new RequestBudget()): HttpDeps {
		return {
			fetch: async (input, init) => this.handle(input, init),
			now: () => this.now,
			sleep: async (ms) => {
				this.slept.push(ms);
				this.now += ms;
			},
			budget,
		};
	}

	/** Answers the next matching request with this response instead of the fake's own, once. */
	once(match: (request: SeenRequest) => boolean, response: () => Response): void {
		const override: Override = (request) => {
			if (!match(request)) return null;
			this.overrides = this.overrides.filter((o) => o !== override);
			return response();
		};
		this.overrides.push(override);
	}

	/** Logs `count` lines in [from, from + spanMs), `failing` of them at ERROR, each arriving `lateMs` after it is written. */
	log(from: number, spanMs: number, count: number, failing: number, lateMs = 60_000): void {
		for (let i = 0; i < count; i++) {
			const timestamp = from + Math.floor((i * spanMs) / count);
			this.events.push({ id: `ev-${from}-${i}`, script: SCRIPT, level: i < failing ? "error" : "info", timestamp, arrivesAtMs: timestamp + lateMs });
		}
	}

	private async handle(input: string, init: RequestInit): Promise<Response> {
		const headers = new Headers(init.headers);
		const body: unknown = typeof init.body === "string" ? JSON.parse(init.body) : null;
		const request: SeenRequest = { method: init.method ?? "GET", url: input, authorization: headers.get("Authorization"), body };
		this.requests.push(request);
		for (const override of this.overrides) {
			const response = override(request);
			if (response !== null) return response;
		}
		const base = `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}`;
		if (request.method === "POST" && input === `${base}/workers/observability/telemetry/query`) return this.query(body);
		if (input === `${base}/workers/scripts/${SCRIPT}/deployments`) {
			if (request.method === "POST") {
				const version = readVersion(body);
				this.deployments.unshift(version);
				return ok({ id: `d-${this.deployments.length}`, strategy: "percentage", versions: [{ version_id: version, percentage: 100 }] });
			}
			return ok({ deployments: this.deployments.map((v, i) => ({ id: `d-${i}`, strategy: "percentage", versions: [{ version_id: v, percentage: 100 }] })) });
		}
		return Response.json({ success: false, errors: [{ code: 7003, message: "No route for the URI" }] }, { status: 404 });
	}

	private query(body: unknown): Response {
		const q = readQuery(body);
		const visible = this.events
			.filter((e) => e.script === q.script && e.timestamp >= q.from && e.timestamp <= q.to && e.arrivesAtMs <= this.now)
			.sort((a, b) => a.timestamp - b.timestamp || a.id.localeCompare(b.id));
		const start = q.offset === null ? 0 : visible.findIndex((e) => e.id === q.offset) + 1;
		const events = visible.slice(start, start + q.limit).map((e) => ({ timestamp: e.timestamp, $metadata: { id: e.id, level: e.level, service: e.script } }));
		return ok({ events: { count: events.length, events } });
	}
}

export function ok(result: unknown): Response {
	return Response.json({ success: true, errors: [], messages: [], result });
}

function readQuery(body: unknown): { script: string; from: number; to: number; offset: string | null; limit: number } {
	const q = JSON.parse(JSON.stringify(body)) as { timeframe: { from: number; to: number }; limit: number; offset?: string; parameters: { filters: Array<{ value: string }> } };
	return { script: q.parameters.filters[0].value, from: q.timeframe.from, to: q.timeframe.to, offset: q.offset ?? null, limit: q.limit };
}

function readVersion(body: unknown): string {
	return (body as { versions: Array<{ version_id: string }> }).versions[0].version_id;
}
