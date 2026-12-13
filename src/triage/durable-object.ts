import { DurableObject } from "cloudflare:workers";
import type { ActionId } from "../core/actions";
import { applyNow, decideNow, recordApproval, type Approval, type ApplyResult, type ApprovalRecord, type RecordedDecision } from "../remediation/guard";
import { buildBurst, buildPostActionLines, MAX_CHAOS_ROWS, type Health, type PostActionScenario } from "../core/chaos";
import { LEARNED_POSTMORTEM_PREFIX } from "../core/learn";
import { deleteKnownErrors, lookupNow, selectKnownErrors, verifyNow, type KedbLookup, type KnownErrorRow, type Verification, type VerifyRequest } from "../remediation/kedb";
import { summarizeTelemetry, type Evidence, type Telemetry } from "../core/diagnosis";
import { countDocumentsByKind, deleteDocument, deleteChaosLogs, selectBurstLogs, selectRecentChaosLogs, trimChaosLogs, writeDocument, selectNewestLearnedPostmortem, selectDocument } from "../store/documents";
import { SearchIndex } from "./search-index";
import { ensureOpenIncident, nextBurstNumber, readBurstNumber, readHealth, readKillSwitch, resolveOpenIncidents, writeHealth, writeKillSwitch, readNewestIncidentFailureType } from "../store/state";
import { migrate } from "../store/schema";
import { selectGuardChecks, selectLatestRunOutcome, selectRecentRunIds, selectRunProposal, writeRunProposal } from "../store/audit";
import { deleteChatMessages, insertChatTurn, type AssistantTurn, selectChatHistory, takePendingCommand, writePendingCommand } from "../store/chat";
import type { PendingCommand } from "../core/command";
import { CHAT_HISTORY_ROWS, CHAT_POSTMORTEMS, CHAT_RUNBOOKS, chatSearchQuery, withNewestLearned, type ChatContext, type ChatEntry } from "../core/chat";
import { proposedActionOf, type ChaosResult, type ConsoleEvent, type ConsoleState, type DebugStats, type GuardCheck, type ProposalView, type SearchHit } from "../core/console";
import { buildSeed, type Document, type FailureType, type Kind } from "../core/seed";

const SNAPSHOT_LOG_LINES = 60;
const RECENT_RUNS = 8;

export class MyDurableObject extends DurableObject<Env> {
	private index!: SearchIndex;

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

			this.index = await SearchIndex.open(sql, started);
			console.log(JSON.stringify({ event: "luxcore_hydrated", seeded, documents: this.index.size(), heapBytes: this.index.heapBytes(), ...this.index.hydration }));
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

	async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
		try {
			if (code === 1000 || (code >= 3000 && code <= 4999)) ws.close(code, reason);
			else ws.close();
		} catch {
			// Already closed.
		}
	}

	async webSocketError(ws: WebSocket): Promise<void> {
		try {
			ws.close();
		} catch {
			// Already closed.
		}
	}

	async upsertDocument(doc: Document): Promise<void> {
		writeDocument(this.ctx.storage.sql, doc);
		// Writes with no await between them commit as one implicit transaction; flush so abort() below cannot share it.
		await this.ctx.storage.sync();
		try {
			this.index.upsert(doc);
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
		this.index.apply(docs, trimmed);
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
			this.index.apply(outcome.docs, outcome.trimmed);
			this.announce(outcome.docs);
		}
		return outcome.docs.length;
	}

	/** Deletes every chaos row and the chat, resolves the open incident, returns to HEALTHY and rebuilds the index in place, keeping sockets open. */
	reset(): ConsoleState {
		const sql = this.ctx.storage.sql;
		this.ctx.storage.transactionSync(() => {
			const now = Date.now();
			deleteChaosLogs(sql);
			deleteChatMessages(sql);
			resolveOpenIncidents(sql, now);
			writeHealth(sql, { status: "HEALTHY", failureType: null, startedAtMs: now });
		});
		this.index.rebuild();
		const state = this.state();
		this.broadcast({ type: "health", health: state.health, docCount: state.docCount, byKind: state.byKind });
		this.broadcast({ type: "logs", replace: true, lines: state.logs });
		this.broadcast({ type: "chat", replace: true, messages: [] });
		return state;
	}

	state(): ConsoleState {
		const sql = this.ctx.storage.sql;
		return {
			health: readHealth(sql),
			docCount: this.index.size(),
			byKind: countDocumentsByKind(sql),
			logs: selectRecentChaosLogs(sql, SNAPSHOT_LOG_LINES),
			killSwitch: readKillSwitch(sql),
			runIds: selectRecentRunIds(sql, RECENT_RUNS),
			chat: selectChatHistory(sql, CHAT_HISTORY_ROWS),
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
		const lookup = this.ctx.storage.transactionSync(() => lookupNow(sql, runId, templates, Date.now()));
		this.broadcast({ type: "run", runId });
		return lookup;
	}

	/** Judges the fix from the lines logged after it, once per run, and updates health, the incident and the KEDB. */
	verifyHealing(runId: string, request: VerifyRequest): Verification {
		const sql = this.ctx.storage.sql;
		const { verification, postmortem } = this.ctx.storage.transactionSync(() => verifyNow(sql, runId, request, Date.now()));
		if (postmortem !== null) this.index.apply([postmortem], []);
		if (!verification.replayed) this.announce([]);
		this.broadcast({ type: "run", runId });
		this.broadcast({ type: "knownErrors" });
		return verification;
	}

	knownErrors(): KnownErrorRow[] {
		return selectKnownErrors(this.ctx.storage.sql, false);
	}

	/**
	 * Deletes one generated postmortem from SQLite and the index. Only pm-learned-* documents can go;
	 * the seed corpus stays. Reset Demo keeps generated postmortems, so this is the way to remove one.
	 */
	/** A runbook, postmortem or log line with its full body, for the console's document view. */
	document(id: string): Document | null {
		return selectDocument(this.ctx.storage.sql, id);
	}

	forgetPostmortem(id: string): "deleted" | "not_found" | "not_generated" {
		if (!id.startsWith(LEARNED_POSTMORTEM_PREFIX)) return "not_generated";
		if (!deleteDocument(this.ctx.storage.sql, id)) return "not_found";
		this.index.apply([], [id]);
		this.announce([]);
		return "deleted";
	}

	/** Empties the KEDB. Reset Demo keeps it, so a second press of the same failure takes the fast path. */
	forgetKnownErrors(): number {
		const sql = this.ctx.storage.sql;
		const deleted = this.ctx.storage.transactionSync(() => deleteKnownErrors(sql));
		this.broadcast({ type: "knownErrors" });
		return deleted;
	}

	/**
	 * Runs the approval policy against live state and records every check under the run's "decide" phase.
	 * The proposal is stored in the same transaction, so a run waiting for approval can show why it proposed its action.
	 */
	decideApproval(runId: string, proposal: ProposalView): RecordedDecision {
		const sql = this.ctx.storage.sql;
		const action = proposedActionOf(proposal);
		const outcome = action === null ? "needs_human" : "proposed";
		const decision = this.ctx.storage.transactionSync(() => {
			const now = Date.now();
			writeRunProposal(sql, runId, proposal, now);
			return decideNow(sql, runId, action, outcome, now);
		});
		this.broadcast({ type: "run", runId });
		return decision;
	}

	recordApproval(runId: string, record: ApprovalRecord): void {
		const sql = this.ctx.storage.sql;
		this.ctx.storage.transactionSync(() => recordApproval(sql, runId, record, Date.now()));
		this.broadcast({ type: "run", runId });
	}

	/** Re-checks the policy against live health and applies the action at most once per run. */
	applyRemediation(runId: string, action: ActionId, approval: Approval): ApplyResult {
		const sql = this.ctx.storage.sql;
		const result = this.ctx.storage.transactionSync(() => applyNow(sql, runId, action, approval, Date.now()));
		if (result.status === "applied" && !result.replayed) {
			const state = this.state();
			this.broadcast({ type: "health", health: state.health, docCount: state.docCount, byKind: state.byKind });
		}
		this.broadcast({ type: "run", runId });
		return result;
	}

	guardChecks(runId: string): GuardCheck[] {
		return selectGuardChecks(this.ctx.storage.sql, runId);
	}

	runProposal(runId: string): ProposalView | null {
		return selectRunProposal(this.ctx.storage.sql, runId);
	}

	killSwitch(): boolean {
		return readKillSwitch(this.ctx.storage.sql);
	}

	/** While on, every action needs a human, whatever its risk attributes. */
	setKillSwitch(on: boolean): boolean {
		writeKillSwitch(this.ctx.storage.sql, on);
		this.broadcast({ type: "killSwitch", enabled: on });
		return on;
	}

	/**
	 * Everything one chat answer is grounded on. The router calls the model between this and recordChat,
	 * so no storage work waits on inference.
	 */
	chatContext(message: string): ChatContext {
		const sql = this.ctx.storage.sql;
		const health = readHealth(sql);
		const query = chatSearchQuery(message, health);
		const evidence = (kind: Kind, limit: number): Evidence[] =>
			query === "" ? [] : this.index.search(query, limit, kind).map((hit) => ({ id: hit.id, kind: hit.kind, failureType: hit.failure_type, title: hit.title, snippet: hit.snippet }));
		const failureType = health.failureType ?? readNewestIncidentFailureType(sql);
		const learned = failureType === null ? null : selectNewestLearnedPostmortem(sql, failureType);
		const newest: Evidence | null =
			learned === null ? null : { id: learned.id, kind: learned.kind, failureType: learned.failureType, title: learned.title, snippet: this.index.snippet(learned, query) };
		return {
			health,
			runbooks: evidence("runbook", CHAT_RUNBOOKS),
			postmortems: withNewestLearned(evidence("postmortem", CHAT_POSTMORTEMS), newest, CHAT_POSTMORTEMS),
			lastRun: selectLatestRunOutcome(sql),
			history: selectChatHistory(sql, CHAT_HISTORY_ROWS),
		};
	}

	/** Stores a question and its answer as one pair, keeps the newest rows, and pushes the pair to every console. */
	recordChat(message: string, reply: AssistantTurn): ChatEntry[] {
		const sql = this.ctx.storage.sql;
		const messages = this.ctx.storage.transactionSync(() => insertChatTurn(sql, message, reply, Date.now(), CHAT_HISTORY_ROWS));
		this.broadcast({ type: "chat", replace: false, messages });
		return messages;
	}

	/** Holds a chat approve or reject until the next message. */
	holdChatCommand(pending: PendingCommand): void {
		writePendingCommand(this.ctx.storage.sql, pending, Date.now());
	}

	/** Every chat message takes the held command, so only the message right after it can send it. */
	takeChatCommand(): PendingCommand | null {
		const sql = this.ctx.storage.sql;
		return this.ctx.storage.transactionSync(() => takePendingCommand(sql));
	}

	search(query: string, limit: number, kind: Kind | null): SearchHit[] {
		return this.index.search(query, limit, kind);
	}

	debugStats(): DebugStats {
		return {
			docCount: this.index.size(),
			byKind: countDocumentsByKind(this.ctx.storage.sql),
			heapBytes: this.index.heapBytes(),
			...this.index.hydration,
		};
	}

	/** Pushes health, and any new log lines, to every console. */
	private announce(lines: Document[]): ConsoleState {
		const state = this.state();
		this.broadcast({ type: "health", health: state.health, docCount: state.docCount, byKind: state.byKind });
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
