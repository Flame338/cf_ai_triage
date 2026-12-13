import type { ChaosResult, Document, ConsoleState, DebugStats, FailureType, Kind, KnownError, PostActionScenario, RunView, SearchHit } from "./types.ts";

export class ApiError extends Error {
	constructor(
		message: string,
		readonly status: number,
		readonly data: Record<string, unknown>,
	) {
		super(message);
	}
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
	const init: RequestInit = { method };
	if (body !== undefined) {
		init.body = JSON.stringify(body);
		init.headers = { "content-type": "application/json" };
	}
	const resp = await fetch(path, init);
	const data: Record<string, unknown> = await resp.json().catch(() => ({}));
	if (!resp.ok) throw new ApiError(typeof data.error === "string" ? data.error : `HTTP ${resp.status}`, resp.status, data);
	return data as T;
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
	remediate: (scenario: PostActionScenario) => call<{ id: string; status: unknown }>("POST", "/api/remediations", { scenario }),
	answer: (id: string, approved: boolean, by: string) => call<{ id: string }>("POST", `/api/remediations/${encodeURIComponent(id)}/approval`, { approved, by }),
	chaos: (failureType: FailureType) => call<Extract<ChaosResult, { ok: true }>>("POST", `/api/chaos/${failureType}`),
	reset: () => call<ConsoleState>("POST", "/api/reset"),
	killSwitch: (enabled: boolean) => call<{ enabled: boolean }>("POST", "/api/kill-switch", { enabled }),
	knownErrors: () => call<{ knownErrors: KnownError[] }>("GET", "/api/known-errors"),
	forgetKnownErrors: () => call<{ deleted: number }>("DELETE", "/api/known-errors"),
	document: (id: string) => call<Document>("GET", `/api/documents/${encodeURIComponent(id)}`),
	forgetPostmortem: (id: string) => call<{ deleted: string }>("DELETE", `/api/postmortems/${encodeURIComponent(id)}`),
	search: (q: string, kind: Kind | null, limit = 10) => {
		const params = new URLSearchParams({ q, limit: String(limit) });
		if (kind !== null) params.set("kind", kind);
		return call<SearchResponse>("GET", `/api/search?${params}`);
	},
};
