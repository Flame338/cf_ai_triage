import type { SearchHit } from "../core/console";
import { highlightQuery } from "../core/highlight";
import { rankSearchCandidates } from "../core/search";
import type { Document, Kind } from "../core/seed";
import { instantiateLuxCore, LuxIndex, type LuxCoreModule } from "../luxcore";
import { selectRankedDocuments } from "../store/documents";

export interface Hydration {
	hydrateMs: number;
	hydratedAt: string;
}

const SNIPPET = { length: 160, startMarker: "**", endMarker: "**" } as const;

export class SearchIndex {
	private constructor(
		private readonly sql: SqlStorage,
		private readonly lux: LuxCoreModule,
		private index: LuxIndex,
		private hydrated: Hydration,
	) {}

	static async open(sql: SqlStorage, hydrationStartedMs: number): Promise<SearchIndex> {
		const lux = await instantiateLuxCore();
		const index = buildIndex(sql, lux);
		return new SearchIndex(sql, lux, index, { hydrateMs: performance.now() - hydrationStartedMs, hydratedAt: new Date().toISOString() });
	}

	get hydration(): Hydration {
		return this.hydrated;
	}

	size(): number {
		return this.index.size();
	}

	heapBytes(): number {
		return this.lux.HEAPU8.length;
	}

	upsert(doc: Document): void {
		this.index.remove(doc.id);
		this.index.add(doc.id, doc.title, doc.body);
	}

	apply(docs: Document[], trimmed: string[]): void {
		try {
			for (const id of trimmed) this.index.remove(id);
			for (const doc of docs) this.upsert(doc);
		} catch (error) {
			console.error(JSON.stringify({ event: "luxcore_update_failed", first: docs[0]?.id, error: String(error) }));
			this.rebuild();
		}
	}

	rebuild(): void {
		const started = performance.now();
		const next = buildIndex(this.sql, this.lux);
		const previous = this.index;
		this.index = next;
		previous.free();
		this.hydrated = { hydrateMs: performance.now() - started, hydratedAt: new Date().toISOString() };
	}

	snippet(doc: Document, query: string, length: number = SNIPPET.length): string {
		const marked = query === "" ? null : this.marked(doc.id, query, length);
		return marked ?? (doc.body.length > length ? `${doc.body.slice(0, length)}…` : doc.body);
	}

	search(query: string, limit: number, kind: Kind | null, snippetLength: number = SNIPPET.length): SearchHit[] {
		const hits = this.index.search(query, this.index.size());
		if (hits.length === 0) return [];
		const rows = selectRankedDocuments(
			this.sql,
			hits.map((h) => h.key),
			kind,
			null,
		);
		const ranked = rankSearchCandidates(
			rows.map((row) => ({
				id: row.id,
				kind: row.kind,
				failureType: row.failureType,
				title: row.title,
				body: row.body,
				createdAtMs: row.createdAtMs,
				score: hits[row.rank - 1].score,
			})),
			kind,
			limit,
		);
		return ranked.map((hit, i) => ({
			rank: i + 1,
			id: hit.id,
			kind: hit.kind,
			failure_type: hit.failureType,
			title: hit.title,
			score: hit.score,
			snippet: this.marked(hit.id, query, snippetLength) ?? "",
			...(hit.collapsedCount === undefined ? {} : { collapsedCount: hit.collapsedCount }),
		}));
	}

	private marked(id: string, query: string, length: number): string | null {
		const options = { ...SNIPPET, length };
		const terms = highlightQuery(query);
		return this.index.snippet(id, "body", terms, options) ?? (terms === query ? null : this.index.snippet(id, "body", query, options));
	}
}

function buildIndex(sql: SqlStorage, lux: LuxCoreModule): LuxIndex {
	const index = LuxIndex.create(lux);
	try {
		for (const row of sql.exec<{ id: string; title: string; body: string }>("SELECT id, title, body FROM documents")) {
			index.add(row.id, row.title, row.body);
		}
	} catch (error) {
		index.free();
		throw error;
	}
	return index;
}
