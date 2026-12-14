import type { FailureType, Kind } from "./seed";
import { collapseKeyOf } from "./templates";

const KIND_PRIOR: Record<Kind, number> = {
	runbook: 2.0,
	postmortem: 1.5,
	log: 1.0,
};

export interface SearchCandidate {
	id: string;
	kind: Kind;
	failureType: FailureType | null;
	title: string;
	body: string;
	createdAtMs: number;
	score: number;
}

export interface RankedCandidate {
	id: string;
	kind: Kind;
	failureType: FailureType | null;
	title: string;
	score: number;
	collapsedCount?: number;
}

export function rankSearchCandidates(candidates: readonly SearchCandidate[], kind: Kind | null, limit: number): RankedCandidate[] {
	const collapsed: { hit: RankedCandidate; order: number }[] = [];
	const logGroups = new Map<string, { hit: RankedCandidate; count: number; createdAtMs: number }>();

	for (let i = 0; i < candidates.length; i++) {
		const c = candidates[i];
		if (c.kind === "log") {
			const key = collapseKeyOf(c.title, c.body);
			const existing = logGroups.get(key);
			if (existing !== undefined) {
				existing.count++;
				existing.hit.collapsedCount = existing.count;
				if (c.score > existing.hit.score) existing.hit.score = c.score;
				if (c.createdAtMs > existing.createdAtMs) {
					existing.createdAtMs = c.createdAtMs;
					existing.hit.id = c.id;
					existing.hit.failureType = c.failureType;
					existing.hit.title = c.title;
				}
				continue;
			}
			const hit: RankedCandidate = { id: c.id, kind: c.kind, failureType: c.failureType, title: c.title, score: c.score };
			logGroups.set(key, { hit, count: 1, createdAtMs: c.createdAtMs });
			collapsed.push({ hit, order: i });
			continue;
		}
		collapsed.push({ hit: { id: c.id, kind: c.kind, failureType: c.failureType, title: c.title, score: c.score }, order: i });
	}

	if (kind === null) {
		collapsed.sort((a, b) => b.hit.score * KIND_PRIOR[b.hit.kind] - a.hit.score * KIND_PRIOR[a.hit.kind] || a.order - b.order);
	}

	return collapsed.slice(0, limit).map((entry) => entry.hit);
}
