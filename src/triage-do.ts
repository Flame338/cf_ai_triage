import { DurableObject } from "cloudflare:workers";
import type { ActionId } from "./actions";
import { applyNow, decideNow, recordApproval, type Approval, type ApplyResult, type ApprovalRecord, type RecordedDecision } from "./guard";
import { buildBurst, buildPostActionLines, MAX_CHAOS_ROWS, type Health, type PostActionScenario } from "./chaos";
import { deleteKnownErrors, lookupNow, selectKnownErrors, verifyNow, type KedbLookup, type KnownErrorRow, type Verification, type VerifyRequest } from "./kedb";
import { instantiateLuxCore, LuxIndex, type LuxCoreModule } from "./luxcore";
import { summarizeTelemetry, type DiagnoseOutcome, type Telemetry } from "./remediation";
import {
	countDocumentsByKind,
	deleteChaosLogs,
	ensureOpenIncident,
	migrate,
	nextBurstNumber,
	readBurstNumber,
	readHealth,
	readKillSwitch,
	resolveOpenIncidents,
	selectBurstLogs,
	selectGuardChecks,
	selectRankedDocuments,
	selectRecentChaosLogs,
	trimChaosLogs,
	writeDocument,
	writeHealth,
	writeKillSwitch,
	type GuardCheckRow,
	type LogLine,
} from "./schema";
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

export interface ConsoleState {
	health: Health;
	docCount: number;
	byKind: Record<Kind, number>;
	/** The newest chaos log lines, oldest first. */
	logs: LogLine[];
}

export type ConsoleEvent =
	| { type: "snapshot"; state: ConsoleState }
	| { type: "health"; health: Health; docCount: number }
	| { type: "logs"; replace: boolean; lines: LogLine[] };

export type ChaosResult = { ok: true; burst: number; lines: number; state: ConsoleState } | { ok: false; health: Health };

const SNAPSHOT_LOG_LINES = 60;

export class MyDurableObject extends DurableObject<Env> {
	private index!: LuxIndex;
	private lux!: LuxCoreModule;
	private hydration!: { hydrateMs: number; hydratedAt: string };

	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env);
		// Clients send "ping" to keep sockets alive; the runtime answers without waking the object.
		ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
		// If this throws, the runtime resets the object and the next request tries again.
		// This reruns on every wake from hibernation, so the index rebuild cost scales with stored chaos rows.
		ctx.blockConcurrencyWhile(async () => {
			const started = performance.now();
			const sql = ctx.storage.sql;
			const seeded = ctx.storage.transactionSync(() => {
				migrate(sql, Date.now());
				if (sql.exec("SELECT 1 FROM documents LIMIT 1").toArray().length > 0) return 0;
				const docs = buildSeed();
				for (const doc of docs) writeDocument(sql, doc);
				return docs.length;
			});

			const lux = await instantiateLuxCore();
			this.index = this.buildIndex(lux);
			this.lux = lux;
			this.hydration = { hydrateMs: performance.now() - started, hydratedAt: new Date().toISOString() };
			console.log(JSON.stringify({ event: "luxcore_hydrated", seeded, documents: this.index.size(), heapBytes: lux.HEAPU8.length, ...this.hydration }));
		});
	}

	/** Upgrades /api/ws to a hibernatable WebSocket and sends a snapshot straight away. */
	async fetch(request: Request): Promise<Response> {
		if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
			return Response.json({ error: "expected a WebSocket upgrade" }, { status: 426, headers: { Upgrade: "websocket" } });
		}
		const { 0: client, 1: server } = new WebSocketPair();
		this.ctx.acceptWebSocket(server);
		server.send(JSON.stringify({ type: "snapshot", state: this.state() } satisfies ConsoleEvent));
		return new Response(null, { status: 101, webSocket: client });
	}

	async webSocketMessage(): Promise<void> {
		// The console only listens; "ping" is answered by the auto-response without reaching here.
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

	/** Writes one burst of failure logs and marks the system DEGRADED, unless it is already unhealthy. */
	chaos(failureType: FailureType): ChaosResult {
		const sql = this.ctx.storage.sql;
		const now = Date.now();
		const outcome = this.ctx.storage.transactionSync(() => {
			const health = readHealth(sql);
			if (health.status !== "HEALTHY") return { ok: false as const, health };
			const burst = nextBurstNumber(sql);
			const docs = buildBurst(failureType, burst, now);
			for (const doc of docs) writeDocument(sql, doc);
			const trimmed = trimChaosLogs(sql, MAX_CHAOS_ROWS);
			const degraded: Health = { status: "DEGRADED", failureType, startedAtMs: now };
			writeHealth(sql, degraded);
			ensureOpenIncident(sql, degraded);
			return { ok: true as const, burst, docs, trimmed };
		});
		if (!outcome.ok) return outcome;

		const { burst, docs, trimmed } = outcome;
		this.reindex(docs, trimmed);
		const state = this.announce(docs);
		return { ok: true, burst, lines: docs.length, state };
	}

	/**
	 * Writes the lines the system logs after a fix, timed after `appliedAtMs`, and returns how many.
	 * The lines are deterministic per run, so a retry rewrites the same rows.
	 */
	emitPostAction(runId: string, appliedAtMs: number, scenario: PostActionScenario): number {
		const sql = this.ctx.storage.sql;
		const outcome = this.ctx.storage.transactionSync(() => {
			const { failureType } = readHealth(sql);
			if (failureType === null) return { docs: [], trimmed: [] };
			const docs = buildPostActionLines(failureType, readBurstNumber(sql), runId, scenario, appliedAtMs);
			for (const doc of docs) writeDocument(sql, doc);
			return { docs, trimmed: trimChaosLogs(sql, MAX_CHAOS_ROWS) };
		});
		if (outcome.docs.length > 0) {
			this.reindex(outcome.docs, outcome.trimmed);
			this.announce(outcome.docs);
		}
		return outcome.docs.length;
	}

	/** Deletes every chaos row, resolves the open incident, returns to HEALTHY and rebuilds the index in place, keeping sockets open. */
	reset(): ConsoleState {
		const sql = this.ctx.storage.sql;
		this.ctx.storage.transactionSync(() => {
			const now = Date.now();
			deleteChaosLogs(sql);
			resolveOpenIncidents(sql, now);
			writeHealth(sql, { status: "HEALTHY", failureType: null, startedAtMs: now });
		});
		this.rebuildIndex();
		const state = this.state();
		this.broadcast({ type: "health", health: state.health, docCount: state.docCount });
		this.broadcast({ type: "logs", replace: true, lines: state.logs });
		return state;
	}

	state(): ConsoleState {
		const sql = this.ctx.storage.sql;
		return {
			health: readHealth(sql),
			docCount: this.index.size(),
			byKind: countDocumentsByKind(sql),
			logs: selectRecentChaosLogs(sql, SNAPSHOT_LOG_LINES),
		};
	}

	/** Health plus a summary of every log line of the open incident, for the remediation workflow. */
	collectTelemetry(): Telemetry {
		const sql = this.ctx.storage.sql;
		return summarizeTelemetry(readHealth(sql), selectBurstLogs(sql, readBurstNumber(sql)));
	}

	/** Looks the incident's templates up in the KEDB and records the result under the run's "kedb" phase. */
	lookupKnownError(runId: string, templates: string[]): KedbLookup {
		const sql = this.ctx.storage.sql;
		return this.ctx.storage.transactionSync(() => lookupNow(sql, runId, templates, Date.now()));
	}

	/** Judges the fix from the lines logged after it, once per run, and updates health, the incident and the KEDB. */
	verifyHealing(runId: string, request: VerifyRequest): Verification {
		const sql = this.ctx.storage.sql;
		const { verification, postmortem } = this.ctx.storage.transactionSync(() => verifyNow(sql, runId, request, Date.now()));
		if (postmortem !== null) this.reindex([postmortem], []);
		if (!verification.replayed) this.announce([]);
		return verification;
	}

	knownErrors(): KnownErrorRow[] {
		return selectKnownErrors(this.ctx.storage.sql, false);
	}

	/** Empties the KEDB. Reset Demo keeps it, so a second press of the same failure takes the fast path. */
	forgetKnownErrors(): number {
		const sql = this.ctx.storage.sql;
		return this.ctx.storage.transactionSync(() => deleteKnownErrors(sql));
	}

	/** Runs the approval policy against live state and records every check under the run's "decide" phase. */
	decideApproval(runId: string, action: ActionId | null, outcome: DiagnoseOutcome["status"]): RecordedDecision {
		const sql = this.ctx.storage.sql;
		return this.ctx.storage.transactionSync(() => decideNow(sql, runId, action, outcome, Date.now()));
	}

	recordApproval(runId: string, record: ApprovalRecord): void {
		const sql = this.ctx.storage.sql;
		this.ctx.storage.transactionSync(() => recordApproval(sql, runId, record, Date.now()));
	}

	/** Re-checks the policy against live health and applies the action at most once per run. */
	applyRemediation(runId: string, action: ActionId, approval: Approval): ApplyResult {
		const sql = this.ctx.storage.sql;
		const result = this.ctx.storage.transactionSync(() => applyNow(sql, runId, action, approval, Date.now()));
		if (result.status === "applied" && !result.replayed) {
			const state = this.state();
			this.broadcast({ type: "health", health: state.health, docCount: state.docCount });
		}
		return result;
	}

	guardChecks(runId: string): GuardCheckRow[] {
		return selectGuardChecks(this.ctx.storage.sql, runId);
	}

	killSwitch(): boolean {
		return readKillSwitch(this.ctx.storage.sql);
	}

	/** While on, every action needs a human, whatever its risk attributes. */
	setKillSwitch(on: boolean): boolean {
		writeKillSwitch(this.ctx.storage.sql, on);
		return on;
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

	private buildIndex(lux: LuxCoreModule): LuxIndex {
		const index = LuxIndex.create(lux);
		try {
			for (const row of this.ctx.storage.sql.exec<{ id: string; title: string; body: string }>("SELECT id, title, body FROM documents")) {
				index.add(row.id, row.title, row.body);
			}
		} catch (error) {
			index.free();
			throw error;
		}
		return index;
	}

	/** Builds a fresh index from SQLite and swaps it in. ctx.abort() would do the same but close every socket. */
	private rebuildIndex(): void {
		const started = performance.now();
		const next = this.buildIndex(this.lux);
		const previous = this.index;
		this.index = next;
		previous.free();
		this.hydration = { hydrateMs: performance.now() - started, hydratedAt: new Date().toISOString() };
	}

	/** Brings the index in line with new and trimmed rows, rebuilding it if an update fails. */
	private reindex(docs: Document[], trimmed: string[]): void {
		try {
			for (const id of trimmed) this.index.remove(id);
			for (const doc of docs) {
				this.index.remove(doc.id);
				this.index.add(doc.id, doc.title, doc.body);
			}
		} catch (error) {
			console.error(JSON.stringify({ event: "luxcore_update_failed", first: docs[0]?.id, error: String(error) }));
			this.rebuildIndex();
		}
	}

	/** Pushes health, and any new log lines, to every console. */
	private announce(lines: Document[]): ConsoleState {
		const state = this.state();
		this.broadcast({ type: "health", health: state.health, docCount: state.docCount });
		if (lines.length > 0) {
			this.broadcast({ type: "logs", replace: false, lines: lines.map(({ id, failureType, title, body, createdAtMs }) => ({ id, failureType, title, body, createdAtMs })) });
		}
		return state;
	}

	private broadcast(event: ConsoleEvent): void {
		const message = JSON.stringify(event);
		for (const ws of this.ctx.getWebSockets()) {
			try {
				ws.send(message);
			} catch {
				// A socket that is closing cannot be written to; its close event cleans it up.
			}
		}
	}
}
