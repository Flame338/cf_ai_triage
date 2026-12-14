const WILDCARD = "<*>";

const VARIABLE_PARTS: readonly RegExp[] = [
	/\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z\b/g,
	/\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b/g,
	/\b[a-z][a-z0-9]*(?:-[a-z0-9]+)+\b/g,
	/\b\d+(?:\.\d+)?(?:[a-zA-Z]+\b|%)?/g,
];

function normalizeMessage(text: string): string {
	let message = text;
	for (const rule of VARIABLE_PARTS) message = message.replace(rule, WILDCARD);
	return message.replace(/\s+/g, " ").trim();
}

export function templateOf(body: string): string | null {
	const match = /^\S+ (WARN|ERROR) (.*)$/.exec(body);
	if (match === null) return null;
	return `${match[1]} ${normalizeMessage(match[2])}`;
}

export function collapseKeyOf(title: string, body: string): string {
	const templated = templateOf(body);
	if (templated !== null) return `${title}\0${templated}`;
	const stripped = body.replace(/^\S+\s+/, "");
	return `${title}\0${normalizeMessage(stripped)}`;
}

export function templateSet(bodies: Iterable<string>): string[] {
	const set = new Set<string>();
	for (const body of bodies) {
		const template = templateOf(body);
		if (template !== null) set.add(template);
	}
	return [...set].sort();
}

export interface Overlap {
	jaccard: number;
	containment: number;
}

export function overlap(a: readonly string[], b: readonly string[]): Overlap {
	if (a.length === 0 || b.length === 0) return { jaccard: 0, containment: 0 };
	const inA = new Set(a);
	const shared = b.filter((t) => inA.has(t)).length;
	return { jaccard: shared / (inA.size + b.length - shared), containment: shared / Math.min(inA.size, b.length) };
}

const MATCH_THRESHOLD: Overlap = { jaccard: 0.4, containment: 0.6 };

export const KNOWN_ERROR_STATUSES = ["active", "demoted"] as const;
export type KnownErrorStatus = (typeof KNOWN_ERROR_STATUSES)[number];

export interface KnownErrorTemplates {
	id: string;
	templates: readonly string[];
}

export type TemplateMatch<E extends KnownErrorTemplates> =
	| { hit: true; entry: E; overlap: Overlap }
	| { hit: false; reason: string; best: { id: string; overlap: Overlap } | null };

export function matchTemplates<E extends KnownErrorTemplates>(templates: readonly string[], entries: readonly E[], threshold: Overlap = MATCH_THRESHOLD): TemplateMatch<E> {
	const scored = entries.map((entry) => ({ entry, overlap: overlap(entry.templates, templates) })).sort((x, y) => y.overlap.jaccard - x.overlap.jaccard || y.overlap.containment - x.overlap.containment);
	const best = scored.length === 0 ? null : { id: scored[0].entry.id, overlap: scored[0].overlap };
	const above = scored.filter((s) => s.overlap.jaccard >= threshold.jaccard && s.overlap.containment >= threshold.containment);
	if (above.length === 0) {
		return { hit: false, reason: entries.length === 0 ? "the KEDB has no active entries" : "no active entry is similar enough", best };
	}
	const [top, next] = above;
	if (next !== undefined && next.overlap.jaccard === top.overlap.jaccard && next.overlap.containment === top.overlap.containment) {
		return { hit: false, reason: `${top.entry.id} and ${next.entry.id} tie for the top match`, best };
	}
	return { hit: true, entry: top.entry, overlap: top.overlap };
}
