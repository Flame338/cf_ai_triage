import type { SearchHit } from "../core/console";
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

	/** Brings the index in line with new and trimmed rows, rebuilding it if an update fails. */
	apply(docs: Document[], trimmed: string[]): void {
		try {
			for (const id of trimmed) this.index.remove(id);
			for (const doc of docs) this.upsert(doc);
		} catch (error) {
			console.error(JSON.stringify({ event: "luxcore_update_failed", first: docs[0]?.id, error: String(error) }));
			this.rebuild();
		}
	}

	/** Builds a fresh index from SQLite and swaps it in. ctx.abort() would do the same but close every socket. */
	rebuild(): void {
		const started = performance.now();
		const next = buildIndex(this.sql, this.lux);
		const previous = this.index;
		this.index = next;
		previous.free();
		this.hydrated = { hydrateMs: performance.now() - started, hydratedAt: new Date().toISOString() };
	}

	snippet(doc: Document, query: string): string {
		const marked = query === "" ? null : this.index.snippet(doc.id, "body", query, SNIPPET);
		return marked ?? (doc.body.length > SNIPPET.length ? `${doc.body.slice(0, SNIPPET.length)}…` : doc.body);
	}

	search(query: string, limit: number, kind: Kind | null): SearchHit[] {
		// The index cannot filter by kind, so a filtered search ranks every match and lets SQLite keep the top `limit` of that kind.
		const hits = this.index.search(query, kind === null ? limit : this.index.size());
		if (hits.length === 0) return [];
		const rows = selectRankedDocuments(
			this.sql,
			hits.map((h) => h.key),
			kind,
			limit,
		);
		return rows.map((row, i) => ({
			rank: i + 1,
			id: row.id,
			kind: row.kind,
			failure_type: row.failureType,
			title: row.title,
			score: hits[row.rank - 1].score,
			snippet: this.index.snippet(row.id, "body", query, SNIPPET) ?? "",
		}));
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
