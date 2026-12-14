import { isRecord, type ParseResult } from "./boundaries";
import type { LineCount, Observation, Since } from "./effects";

export const API_BASE = "https://api.cloudflare.com/client/v4";
export const MAX_EVENTS_PER_REQUEST = 2_000;
export const RATE_LIMIT_REQUESTS = 1_200;
export const RATE_LIMIT_WINDOW_MS = 5 * 60_000;
export const LOG_RETENTION_MS = 7 * 24 * 60 * 60_000;
export const OBSERVE_WINDOW_MS = 5 * 60_000;
export const ALLOWED_LATENESS_MS = 2 * 60_000;
export const CONTROL_WINDOW_MS = 30 * 60_000;
export const MAX_PAGES_PER_COUNT = 10;
export const SELF_SCRIPT_NAME = "cf-ai-triage";
const FAILING_LEVELS = new Set(["warn", "warning", "error", "fatal"]);

export interface Range {
	from: number;
	to: number;
}

export type ObservePlan = { status: "ready"; window: Range; control: Range } | Exclude<Observation, { status: "observed" }>;

export function planObservation(since: Since, nowMs: number): ObservePlan {
	const window = { from: since.appliedAtMs, to: since.appliedAtMs + OBSERVE_WINDOW_MS };
	const readyAtMs = window.to + ALLOWED_LATENESS_MS;
	if (nowMs < readyAtMs) return { status: "not_yet", readyAtMs };
	const controlTo = Math.min(since.incidentStartedAtMs, since.appliedAtMs);
	const control = { from: controlTo - CONTROL_WINDOW_MS, to: controlTo };
	if (control.from < nowMs - LOG_RETENTION_MS) {
		return { status: "unavailable", reason: `Workers logs are kept for 7 days, and the control period from ${new Date(control.from).toISOString()} has expired` };
	}
	return { status: "ready", window, control };
}

export function telemetryQuery(script: string, range: Range, offset: string | null): Record<string, unknown> {
	return {
		queryId: `cf-ai-triage-observe-${range.from}-${range.to}`,
		timeframe: range,
		view: "events",
		limit: MAX_EVENTS_PER_REQUEST,
		...(offset === null ? {} : { offset, offsetDirection: "next" }),
		parameters: { filterCombination: "and", filters: [{ kind: "filter", key: "$metadata.service", operation: "eq", type: "string", value: script }] },
	};
}

export interface EventsPage {
	count: LineCount;
	lastId: string | null;
	full: boolean;
}

export function parseEventsPage(body: unknown): ParseResult<EventsPage> {
	const result = isRecord(body) && body.success === true && isRecord(body.result) ? body.result : null;
	const events = result !== null && isRecord(result.events) ? result.events.events : undefined;
	if (!Array.isArray(events)) return { ok: false, error: `unexpected telemetry answer: ${describeErrors(body)}` };
	let failing = 0;
	let lastId: string | null = null;
	for (const event of events) {
		const meta = isRecord(event) && isRecord(event.$metadata) ? event.$metadata : {};
		const level = typeof meta.level === "string" ? meta.level.toLowerCase() : "";
		if (FAILING_LEVELS.has(level) || (typeof meta.error === "string" && meta.error !== "")) failing++;
		if (typeof meta.id === "string") lastId = meta.id;
	}
	return { ok: true, value: { count: { lines: events.length, failing }, lastId, full: events.length >= MAX_EVENTS_PER_REQUEST } };
}

export function retryAtMs(header: string | null, nowMs: number): number {
	if (header !== null && /^\d+$/.test(header.trim())) return nowMs + Number(header.trim()) * 1_000;
	const date = header === null ? Number.NaN : Date.parse(header);
	return Number.isNaN(date) ? nowMs + RATE_LIMIT_WINDOW_MS : Math.max(nowMs, date);
}

/** Other isolates and clients count against the same Cloudflare API limit, so a 429 is still possible and is handled where the request is made. */
export class RequestBudget {
	private readonly sent: number[] = [];
	constructor(private readonly limit = RATE_LIMIT_REQUESTS, private readonly windowMs = RATE_LIMIT_WINDOW_MS) {}

	take(nowMs: number): { ok: true } | { ok: false; retryAtMs: number } {
		while (this.sent.length > 0 && this.sent[0] <= nowMs - this.windowMs) this.sent.shift();
		if (this.sent.length >= this.limit) return { ok: false, retryAtMs: this.sent[0] + this.windowMs };
		this.sent.push(nowMs);
		return { ok: true };
	}
}

export interface RollbackPlan {
	fromVersion: string;
	toVersion: string;
}

export function planRollback(body: unknown): ParseResult<RollbackPlan> {
	const result = isRecord(body) && body.success === true && isRecord(body.result) ? body.result : null;
	const deployments = result !== null && Array.isArray(result.deployments) ? result.deployments : null;
	if (deployments === null) return { ok: false, error: `unexpected deployments answer: ${describeErrors(body)}` };
	const versions = deployments.map(soleVersion);
	const [active] = versions;
	if (active === undefined || active === null) return { ok: false, error: "the active deployment is not one version at 100 percent" };
	const previous = versions.slice(1).find((v) => v !== null && v !== active);
	if (previous === undefined || previous === null) return { ok: false, error: "no earlier version to roll back to" };
	return { ok: true, value: { fromVersion: active, toVersion: previous } };
}

export function decodeRollbackPlan(value: unknown): RollbackPlan | null {
	return isRecord(value) && typeof value.fromVersion === "string" && typeof value.toVersion === "string" ? { fromVersion: value.fromVersion, toVersion: value.toVersion } : null;
}

export function activeVersion(body: unknown): string | null {
	const result = isRecord(body) && isRecord(body.result) ? body.result : null;
	return result !== null && Array.isArray(result.deployments) ? soleVersion(result.deployments[0]) : null;
}

export function rollbackDeployment(plan: RollbackPlan, key: string): Record<string, unknown> {
	return { strategy: "percentage", versions: [{ version_id: plan.toVersion, percentage: 100 }], annotations: { "workers/message": `cf-ai-triage rollback ${key}` } };
}

function soleVersion(deployment: unknown): string | null {
	if (!isRecord(deployment) || !Array.isArray(deployment.versions) || deployment.versions.length !== 1) return null;
	const [only] = deployment.versions;
	return isRecord(only) && only.percentage === 100 && typeof only.version_id === "string" ? only.version_id : null;
}

export function describeErrors(body: unknown): string {
	const errors = isRecord(body) && Array.isArray(body.errors) ? body.errors : [];
	const messages = errors.map((e) => (isRecord(e) ? [e.code, e.message].filter((p) => p !== undefined).join(" ") : "")).filter((m) => m !== "");
	return messages.length > 0 ? messages.join("; ") : "no error message";
}
