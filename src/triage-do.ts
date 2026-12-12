import { DurableObject } from "cloudflare:workers";
import { instantiateLuxCore, LuxIndex, type LuxCoreModule } from "./luxcore";
import { countDocumentsByKind, SCHEMA, selectRankedDocuments, writeDocument } from "./schema";
import { buildSeed, type Document, type FailureType, type Kind } from "./seed";

export interface SearchHit {
	rank: number;
	id: string;
	kind: Kind;
	failure_type: FailureType | null;
	title: string;
	score: number;
	snippet: string;
}

export interface DebugStats {
	/** Documents in the LuxCore index; byKind counts SQLite rows, so the two disagree if the index drifts. */
	docCount: number;
	byKind: Record<Kind, number>;
	hydrateMs: number;
	heapBytes: number;
	hydratedAt: string;
}

export class MyDurableObject extends DurableObject<Env> {
	private index!: LuxIndex;
	private lux!: LuxCoreModule;
	private hydration!: { hydrateMs: number; hydratedAt: string };

	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env);
		// If this throws, the runtime resets the object and the next request tries again.
		ctx.blockConcurrencyWhile(async () => {
			const started = performance.now();
			const sql = ctx.storage.sql;
			sql.exec(SCHEMA);
			const seeded = ctx.storage.transactionSync(() => {
				if (sql.exec("SELECT 1 FROM documents LIMIT 1").toArray().length > 0) return 0;
				const docs = buildSeed();
				for (const doc of docs) writeDocument(sql, doc);
				return docs.length;
			});

			const lux = await instantiateLuxCore();
			const index = LuxIndex.create(lux);
			try {
				for (const row of sql.exec<{ id: string; title: string; body: string }>("SELECT id, title, body FROM documents")) {
					index.add(row.id, row.title, row.body);
				}
			} catch (error) {
				index.free();
				throw error;
			}
			this.index = index;
			this.lux = lux;
			this.hydration = { hydrateMs: performance.now() - started, hydratedAt: new Date().toISOString() };
			console.log(JSON.stringify({ event: "luxcore_hydrated", seeded, documents: index.size(), heapBytes: lux.HEAPU8.length, ...this.hydration }));
		});
	}

	async upsertDocument(doc: Document): Promise<void> {
		writeDocument(this.ctx.storage.sql, doc);
		// Writes with no await between them commit as one implicit transaction; flush so abort() below cannot share it.
		await this.ctx.storage.sync();
		try {
			this.index.remove(doc.id);
			this.index.add(doc.id, doc.title, doc.body);
		} catch (error) {
			this.ctx.abort(`index update failed for ${doc.id}: ${error}`);
			throw error;
		}
	}

	search(query: string, limit: number, kind: Kind | null): SearchHit[] {
		// The index cannot filter by kind, so a filtered search ranks every match and lets SQLite keep the top `limit` of that kind.
		const hits = this.index.search(query, kind === null ? limit : this.index.size());
		if (hits.length === 0) return [];
		const rows = selectRankedDocuments(
			this.ctx.storage.sql,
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
			snippet: this.index.snippet(row.id, "body", query, { length: 160, startMarker: "**", endMarker: "**" }) ?? "",
		}));
	}

	debugStats(): DebugStats {
		return {
			docCount: this.index.size(),
			byKind: countDocumentsByKind(this.ctx.storage.sql),
			heapBytes: this.lux.HEAPU8.length,
			...this.hydration,
		};
	}
}
