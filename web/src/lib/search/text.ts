import type { Kind, KnownError } from "#lib/types.ts";

export const MAX_QUERY_LENGTH = 256;

export const KIND_CHIPS: { kind: Kind | null; label: string }[] = [
	{ kind: null, label: "all" },
	{ kind: "runbook", label: "Runbooks" },
	{ kind: "postmortem", label: "Postmortems" },
	{ kind: "log", label: "Logs" },
];

export const QUICK_QUERIES = ["timeout acquiring connection", "502 Bad Gateway", "128MB ceiling"];

export function parseKind(value: string | null): Kind | null {
	return value === "runbook" || value === "postmortem" || value === "log" ? value : null;
}

/** Shortens uuids and long hex ids the way the old console did, so ids fit on a card. */
export function shortId(id: string): string {
	return id.replace(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|[0-9a-f]{12,}/g, (hash) => `${hash.slice(0, 6)}…`);
}

/** LuxCore wraps matched terms in **…**: odd parts are matches. */
export function splitSnippet(snippet: string): { text: string; match: boolean }[] {
	return snippet
		.split("**")
		.map((text, i) => ({ text, match: i % 2 === 1 }))
		.filter((part) => part.text !== "");
}

/** Known errors whose failure type, action, id or log templates contain every query term. */
export function matchKnownErrors(knownErrors: KnownError[], query: string): KnownError[] {
	const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
	if (terms.length === 0) return [];
	return knownErrors.filter((ke) => {
		const haystack = [ke.id, ke.failureType ?? "", (ke.failureType ?? "").replaceAll("_", " "), ke.actionId, ke.actionId.replaceAll("_", " "), ...ke.templates].join("\n").toLowerCase();
		return terms.every((term) => haystack.includes(term));
	});
}
