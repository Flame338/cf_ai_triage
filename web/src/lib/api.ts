import { isRecord } from "../../../src/core/boundaries";
import type {
	AutoTriageView,
	ChaosResult,
	ConsoleState,
	CustomBurstInput,
	DebugStats,
	Document,
	FailureType,
	Kind,
	KnownError,
	McpConfig,
	RunbookInput,
	RunView,
	SearchHit,
	TargetRequest,
	TemplatePreview,
	TrafficTick,
} from "./types.ts";

export class ApiError extends Error {
	constructor(
		message: string,
		readonly status: number,
		readonly data: Record<string, unknown>,
	) {
		super(message);
	}
}

let clockOffsetMs = 0;

export const serverNow = () => Date.now() + clockOffsetMs;

function syncClock(sentMs: number, date: string | null) {
	const serverMs = date === null ? NaN : Date.parse(date);
	if (!Number.isNaN(serverMs)) clockOffsetMs = serverMs + 500 - (sentMs + Date.now()) / 2;
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
	const init: RequestInit = { method, cache: "no-store" };
	if (body !== undefined) {
		init.body = JSON.stringify(body);
		init.headers = { "content-type": "application/json" };
	}
	const sent = Date.now();
	const resp = await fetch(path, init);
	syncClock(sent, resp.headers.get("date"));
	const data: unknown = await resp.json().catch(() => ({}));
	if (!resp.ok) {
		const body = isRecord(data) ? data : {};
		throw new ApiError(errorOf(resp.status, body), resp.status, body);
	}
	return trustServer<T>(data);
}

export function trustServer<T>(data: unknown): T {
	return data as T;
}

/** The server's reason, with the status that says whether waiting helps: 429 is this sandbox's rate, 503 the shared AI budget. */
function errorOf(status: number, data: Record<string, unknown>): string {
	const reason = typeof data.error === "string" ? data.error : `HTTP ${status}`;
	if (status === 429) return `Rate limited: ${reason}`;
	if (status === 503) return `Unavailable: ${reason}`;
	return reason;
}

/** A chat stream error carries the response body as its message; show the JSON reason when there is one. */
export function chatErrorText(error: Error | undefined): string {
	const fallback = "The assistant is unavailable; try again shortly.";
	if (error === undefined || error.message === "") return fallback;
	try {
		const data: unknown = JSON.parse(error.message);
		if (typeof data === "object" && data !== null && "error" in data && typeof data.error === "string") return data.error;
	} catch {
		// Not JSON: a message from the stream itself.
	}
	return error.message;
}

export interface SearchResponse {
	query: string;
	kind: Kind | null;
	count: number;
	results: SearchHit[];
}

export const api = {
	state: () => call<ConsoleState>("GET", "/api/state"),
	stats: () => call<DebugStats>("GET", "/api/debug/stats"),
	runs: () => call<{ runs: RunView[] }>("GET", "/api/remediations"),
	run: (id: string) => call<RunView>("GET", `/api/remediations/${encodeURIComponent(id)}`),
	remediate: () => call<{ id: string; status: unknown }>("POST", "/api/remediations"),
	answer: (id: string, approved: boolean, by: string) => call<{ id: string }>("POST", `/api/remediations/${encodeURIComponent(id)}/approval`, { approved, by }),
	chaos: (failureType: FailureType) => call<Extract<ChaosResult, { ok: true }>>("POST", `/api/chaos/${failureType}`),
	reset: () => call<ConsoleState>("POST", "/api/reset"),
	killSwitch: (enabled: boolean) => call<{ enabled: boolean }>("POST", "/api/kill-switch", { enabled }),
	autoTriage: (enabled: boolean) => call<AutoTriageView>("POST", "/api/auto-triage", { enabled }),
	traffic: () => call<TrafficTick>("POST", "/api/traffic"),
	realAppRequests: () => call<{ requests: TargetRequest[] }>("GET", "/api/real-app/requests"),
	realAppCapability: () => call<{ url: string }>("GET", "/api/real-app/capability"),
	mcpConfig: () => call<McpConfig>("GET", "/api/mcp/config"),
	knownErrors: () => call<{ knownErrors: KnownError[] }>("GET", "/api/known-errors"),
	forgetKnownErrors: () => call<{ deleted: number }>("DELETE", "/api/known-errors"),
	poisonKnownError: (id: string) => call<{ poisoned: string; actionId: string }>("POST", `/api/known-errors/${encodeURIComponent(id)}/poison`),
	document: (id: string) => call<Document>("GET", `/api/documents/${encodeURIComponent(id)}`),
	forgetPostmortem: (id: string) => call<{ deleted: string }>("DELETE", `/api/postmortems/${encodeURIComponent(id)}`),
	runbooks: () => call<{ runbooks: Document[] }>("GET", "/api/runbooks"),
	createRunbook: (input: RunbookInput) => call<{ runbook: Document }>("POST", "/api/runbooks", input),
	updateRunbook: (id: string, input: RunbookInput) => call<{ runbook: Document }>("PUT", `/api/runbooks/${encodeURIComponent(id)}`, input),
	deleteRunbook: (id: string) => call<{ deleted: string }>("DELETE", `/api/runbooks/${encodeURIComponent(id)}`),
	clearRunbooks: () => call<{ deleted: number }>("DELETE", "/api/runbooks"),
	previewBurst: (input: CustomBurstInput) => call<TemplatePreview>("POST", "/api/playground/preview", input),
	injectCustomBurst: (input: CustomBurstInput) => call<Extract<ChaosResult, { ok: true }>>("POST", "/api/playground/burst", input),
	search: (q: string, kind: Kind | null, limit = 10) => {
		const params = new URLSearchParams({ q, limit: String(limit) });
		if (kind !== null) params.set("kind", kind);
		return call<SearchResponse>("GET", `/api/search?${params}`);
	},
};
