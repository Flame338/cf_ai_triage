/**
 * Log templates and template-set matching for the Known Error Database (KEDB).
 *
 * A template is a WARN or ERROR line with its variable parts replaced by <*>, so every burst of
 * one failure produces the same few templates. An incident's fingerprint is its set of distinct
 * templates. Bursts are random draws, so a burst can miss a template (coupon-collector dropout);
 * matching therefore compares sets by overlap instead of hashing the whole set, where one missing
 * template would change the hash completely.
 */

export const WILDCARD = "<*>";

/** Rules applied in order. Each replaces a variable part of a log message with <*>. */
const VARIABLE_PARTS: readonly RegExp[] = [
	// ISO timestamps anywhere in the message.
	/\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z\b/g,
	// IPv4 addresses, with an optional port.
	/\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b/g,
	// Service and pod names: lowercase words joined by hyphens, such as orders-api or image-resizer-412x.
	// Bursts rotate the service a line is logged for, so the name is a variable, not part of the template.
	/\b[a-z][a-z0-9]*(?:-[a-z0-9]+)+\b/g,
	// Numbers with an optional unit or percent sign: 5000ms, 2048MB, 45s, 30.000, 90%.
	/\b\d+(?:\.\d+)?(?:[a-zA-Z]+\b|%)?/g,
];

/**
 * The template of one log line body ("<timestamp> <LEVEL> <message>"), or null for lines below WARN.
 * The level stays in the template, so the same message at WARN and at ERROR are different templates.
 */
export function templateOf(body: string): string | null {
	const match = /^\S+ (WARN|ERROR) (.*)$/.exec(body);
	if (match === null) return null;
	let message = match[2];
	for (const rule of VARIABLE_PARTS) message = message.replace(rule, WILDCARD);
	return `${match[1]} ${message.replace(/\s+/g, " ").trim()}`;
}

/** The distinct templates of the WARN and ERROR lines among `bodies`, sorted. */
export function templateSet(bodies: Iterable<string>): string[] {
	const set = new Set<string>();
	for (const body of bodies) {
		const template = templateOf(body);
		if (template !== null) set.add(template);
	}
	return [...set].sort();
}

export interface Overlap {
	/** |A ∩ B| / |A ∪ B|: 1 when the sets are equal. */
	jaccard: number;
	/** |A ∩ B| / min(|A|, |B|): 1 when one set holds the other, which is what dropout produces. */
	containment: number;
}

export function overlap(a: readonly string[], b: readonly string[]): Overlap {
	if (a.length === 0 || b.length === 0) return { jaccard: 0, containment: 0 };
	const inA = new Set(a);
	const shared = b.filter((t) => inA.has(t)).length;
	return { jaccard: shared / (inA.size + b.length - shared), containment: shared / Math.min(inA.size, b.length) };
}

/**
 * Both must hold for a match. Over 20,000 bursts per failure, two bursts of one failure overlapped
 * by at least Jaccard 0.4 and containment 0.67, and bursts of different failures shared no template.
 * Containment carries the match; Jaccard stops a one-template set matching a large entry.
 */
export const MATCH_THRESHOLD: Overlap = { jaccard: 0.4, containment: 0.6 };

/** An active entry is matched on the fast path; a demoted one failed verification and is not. */
export const KNOWN_ERROR_STATUSES = ["active", "demoted"] as const;
export type KnownErrorStatus = (typeof KNOWN_ERROR_STATUSES)[number];

export interface KnownErrorTemplates {
	id: string;
	templates: readonly string[];
}

export type TemplateMatch<E extends KnownErrorTemplates> =
	| { hit: true; entry: E; overlap: Overlap }
	| { hit: false; reason: string; best: { id: string; overlap: Overlap } | null };

/**
 * The one entry whose templates match `templates` above the threshold with the highest Jaccard.
 * No entry above the threshold is a miss, and so is a tie for the top, since a tie gives no single answer.
 */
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
