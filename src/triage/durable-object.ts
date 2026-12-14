import { DurableObject } from "cloudflare:workers";
import type { ActionId } from "../core/actions";
import { applyNow, decideNow, recordApproval, type Approval, type ApplyResult, type ApprovalRecord, type RecordedDecision } from "../remediation/guard";
import type { PostActionScenario } from "../core/chaos";
import { LEARNED_POSTMORTEM_PREFIX } from "../core/learn";
import { deleteKnownErrors, lookupNow, selectKnownErrors, verifyNow, type KedbLookup, type KnownErrorRow, type Verification, type VerifyRequest } from "../remediation/kedb";
import { summarizeTelemetry, type Telemetry } from "../core/diagnosis";
import { countDocumentsByKind, deleteDocument, deleteChaosLogs, selectBurstLogs, selectRecentChaosLogs, writeDocument, selectDocument } from "../store/documents";
import { SearchIndex } from "./search-index";
import { readBurstNumber, readHealth, readKillSwitch, resolveOpenIncidents, writeHealth, writeKillSwitch } from "../store/state";
import { migrate } from "../store/schema";
import { selectGuardChecks, selectRecentRunIds, selectRunProposal, writeRunProposal } from "../store/audit";
import { deleteChatMessages, insertChatTurn, type AssistantTurn, selectChatHistory, takePendingCommand, writePendingCommand } from "../store/chat";
import type { PendingCommand } from "../core/command";
import { CHAT_HISTORY_ROWS, type ChatContext, type ChatEntry } from "../core/chat";
import { proposedActionOf, type ChaosResult, type ConsoleState, type DebugStats, type GuardCheck, type ProposalView, type SearchHit } from "../core/console";
import { buildSeed, type Document, type FailureType, type Kind } from "../core/seed";
import { buildChatContext } from "./chat-context";
import { closeSocket, ConsoleHub } from "./console-hub";
import { injectBurst, writePostActionLines, type Written } from "./simulator";

const SNAPSHOT_LOG_LINES = 60;
const RECENT_RUNS = 8;

export class MyDurableObject extends DurableObject<Env> {
	private index!: SearchIndex;
	private readonly hub: ConsoleHub;

	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env);
		this.hub = new ConsoleHub(ctx);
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
		return this.hub.accept(this.state());
	}

	async webSocketMessage(): Promise<void> {
		// The console only listens; "ping" is answered by the auto-response without reaching here.
	}

	async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
		closeSocket(ws, code, reason);
	}

	async webSocketError(ws: WebSocket): Promise<void> {
		closeSocket(ws);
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
		const outcome = injectBurst(this.ctx.storage, failureType, Date.now());
		if (!outcome.ok) return outcome;
		const state = this.publish(outcome);
		return { ok: true, burst: outcome.burst, lines: outcome.docs.length, state };
	}

	/** Writes the lines the simulated system logs after a fix and returns how many; a retry rewrites the same rows. */
	emitPostAction(runId: string, appliedAtMs: number, scenario: PostActionScenario): number {
		const written = writePostActionLines(this.ctx.storage, runId, appliedAtMs, scenario);
		if (written.docs.length > 0) this.publish(written);
		return written.docs.length;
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
		this.hub.health(state);
		this.hub.send({ type: "logs", replace: true, lines: state.logs });
		this.hub.send({ type: "chat", replace: true, messages: [] });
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
		this.hub.send({ type: "run", runId });
		return lookup;
	}

	/** Judges the fix from the lines logged after it, once per run, and updates health, the incident and the KEDB. */
	verifyHealing(runId: string, request: VerifyRequest): Verification {
		const sql = this.ctx.storage.sql;
		const { verification, postmortem } = this.ctx.storage.transactionSync(() => verifyNow(sql, runId, request, Date.now()));
		if (postmortem !== null) this.index.apply([postmortem], []);
		if (!verification.replayed) this.announce([]);
		this.hub.send({ type: "run", runId });
		this.hub.send({ type: "knownErrors" });
		return verification;
	}

	knownErrors(): KnownErrorRow[] {
		return selectKnownErrors(this.ctx.storage.sql, false);
	}

	/** A runbook, postmortem or log line with its full body, for the console's document view. */
	document(id: string): Document | null {
		return selectDocument(this.ctx.storage.sql, id);
	}

	/**
	 * Deletes one generated postmortem from SQLite and the index. Only pm-learned-* documents can go;
	 * the seed corpus stays. Reset Demo keeps generated postmortems, so this is the way to remove one.
	 */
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
		this.hub.send({ type: "knownErrors" });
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
		this.hub.send({ type: "run", runId });
		return decision;
	}

	recordApproval(runId: string, record: ApprovalRecord): void {
		const sql = this.ctx.storage.sql;
		this.ctx.storage.transactionSync(() => recordApproval(sql, runId, record, Date.now()));
		this.hub.send({ type: "run", runId });
	}

	/** Re-checks the policy against live health and applies the action at most once per run. */
	applyRemediation(runId: string, action: ActionId, approval: Approval): ApplyResult {
		const sql = this.ctx.storage.sql;
		const result = this.ctx.storage.transactionSync(() => applyNow(sql, runId, action, approval, Date.now()));
		if (result.status === "applied" && !result.replayed) this.hub.health(this.state());
		this.hub.send({ type: "run", runId });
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
		this.hub.send({ type: "killSwitch", enabled: on });
		return on;
	}

	/**
	 * Everything one chat answer is grounded on. The router calls the model between this and recordChat,
	 * so no storage work waits on inference.
	 */
	chatContext(message: string): ChatContext {
		return buildChatContext(this.ctx.storage.sql, this.index, message);
	}

	/** Stores a question and its answer as one pair, keeps the newest rows, and pushes the pair to every console. */
	recordChat(message: string, reply: AssistantTurn): ChatEntry[] {
		const sql = this.ctx.storage.sql;
		const messages = this.ctx.storage.transactionSync(() => insertChatTurn(sql, message, reply, Date.now(), CHAT_HISTORY_ROWS));
		this.hub.send({ type: "chat", replace: false, messages });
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

	/** Indexes new and trimmed rows, then pushes health and the new lines to every console. */
	private publish({ docs, trimmed }: Written): ConsoleState {
		this.index.apply(docs, trimmed);
		return this.announce(docs);
	}

	/** Pushes health, and any new log lines, to every console. */
	private announce(lines: Document[]): ConsoleState {
		const state = this.state();
		this.hub.health(state);
		this.hub.logs(lines);
		return state;
	}
}
