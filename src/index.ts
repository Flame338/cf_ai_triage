import { DurableObject } from "cloudflare:workers";
import { instantiateLuxCore, LuxIndex, type LuxCoreModule } from "./luxcore";
import { buildSeed, KINDS, type Document, type FailureType, type Kind } from "./seed";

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

const MAX_QUERY_LENGTH = 256;
const DEFAULT_LIMIT = 5;
const MAX_LIMIT = 20;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS documents (
	id           TEXT PRIMARY KEY,
	kind         TEXT NOT NULL CHECK (kind IN (${KINDS.map((k) => `'${k}'`).join(", ")})),
	failure_type TEXT,
	title        TEXT NOT NULL,
	body         TEXT NOT NULL,
	created_at   INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS incidents (
	id           TEXT PRIMARY KEY,
	status       TEXT NOT NULL,
	failure_type TEXT,
	summary      TEXT NOT NULL,
	opened_at    INTEGER NOT NULL,
	resolved_at  INTEGER
);
CREATE TABLE IF NOT EXISTS messages (
	id          INTEGER PRIMARY KEY AUTOINCREMENT,
	incident_id TEXT NOT NULL REFERENCES incidents (id),
	role        TEXT NOT NULL,
	content     TEXT NOT NULL,
	created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS messages_by_incident ON messages (incident_id, id);
CREATE TABLE IF NOT EXISTS guard_checks (
	id          INTEGER PRIMARY KEY AUTOINCREMENT,
	incident_id TEXT REFERENCES incidents (id),
	message_id  INTEGER REFERENCES messages (id),
	check_name  TEXT NOT NULL,
	passed      INTEGER NOT NULL CHECK (passed IN (0, 1)),
	detail      TEXT,
	created_at  INTEGER NOT NULL
);
`;

const UPSERT_DOCUMENT = `
INSERT INTO documents (id, kind, failure_type, title, body, created_at) VALUES (?, ?, ?, ?, ?, ?)
ON CONFLICT (id) DO UPDATE SET
	kind = excluded.kind, failure_type = excluded.failure_type, title = excluded.title,
	body = excluded.body, created_at = excluded.created_at`;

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
		const rows = this.ctx.storage.sql
			.exec<{ id: string; kind: Kind; failure_type: FailureType | null; title: string; rank: number }>(
				`SELECT d.id, d.kind, d.failure_type, d.title, CAST(h.key AS INTEGER) + 1 AS rank
				 FROM json_each(?1) AS h JOIN documents AS d ON d.id = h.value
				 WHERE ?2 IS NULL OR d.kind = ?2
				 ORDER BY CAST(h.key AS INTEGER) LIMIT ?3`,
				JSON.stringify(hits.map((h) => h.key)),
				kind,
				limit,
			)
			.toArray();
		return rows.map((row, i) => ({
			rank: i + 1,
			id: row.id,
			kind: row.kind,
			failure_type: row.failure_type,
			title: row.title,
			score: hits[row.rank - 1].score,
			snippet: this.index.snippet(row.id, "body", query, { length: 160, startMarker: "**", endMarker: "**" }) ?? "",
		}));
	}

	debugStats(): DebugStats {
		const byKind = Object.fromEntries(KINDS.map((kind) => [kind, 0])) as Record<Kind, number>;
		for (const row of this.ctx.storage.sql.exec<{ kind: Kind; n: number }>("SELECT kind, COUNT(*) AS n FROM documents GROUP BY kind")) {
			byKind[row.kind] = row.n;
		}
		return { docCount: this.index.size(), byKind, heapBytes: this.lux.HEAPU8.length, ...this.hydration };
	}
}

function writeDocument(sql: SqlStorage, doc: Document): void {
	sql.exec(UPSERT_DOCUMENT, doc.id, doc.kind, doc.failureType, doc.title, doc.body, doc.createdAtMs);
}

export default {
	async fetch(request, env): Promise<Response> {
		const url = new URL(request.url);
		if (url.pathname !== "/api/search" && url.pathname !== "/api/debug/stats") {
			return json({ error: "not found" }, 404);
		}
		if (request.method !== "GET") {
			return json({ error: "method not allowed" }, 405, { Allow: "GET" });
		}
		if (url.pathname === "/api/debug/stats") {
			return json(await triage(env).debugStats());
		}
		return search(url, env);
	},
} satisfies ExportedHandler<Env>;

async function search(url: URL, env: Env): Promise<Response> {
	const query = (url.searchParams.get("q") ?? "").trim();
	if (query === "") {
		return json({ error: "q is required" }, 400);
	}
	if (query.length > MAX_QUERY_LENGTH) {
		return json({ error: `q is longer than ${MAX_QUERY_LENGTH} characters` }, 400);
	}

	const limitParam = url.searchParams.get("limit");
	const limit = limitParam === null ? DEFAULT_LIMIT : Number(limitParam);
	if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
		return json({ error: `limit must be an integer from 1 to ${MAX_LIMIT}` }, 400);
	}

	const kindParam = url.searchParams.get("kind");
	if (kindParam !== null && !(KINDS as readonly string[]).includes(kindParam)) {
		return json({ error: `kind must be one of ${KINDS.join(", ")}` }, 400);
	}

	const results = await triage(env).search(query, limit, kindParam as Kind | null);
	return json({ query, kind: kindParam, count: results.length, results });
}

function triage(env: Env) {
	return env.MY_DURABLE_OBJECT.getByName("triage");
}

function json(body: unknown, status = 200, headers: HeadersInit = {}): Response {
	return Response.json(body, { status, headers });
}
