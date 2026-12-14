import { DurableObject } from "cloudflare:workers";
import type { ActionId } from "../core/actions";
import { applyNow, decideNow, recordApproval, type Approval, type ApplyResult, type ApprovalRecord, type RecordedDecision } from "../remediation/guard";
import { buildBurst, buildPostActionLines, MAX_CHAOS_ROWS, type Health, type PostActionScenario } from "../core/chaos";
import { LEARNED_POSTMORTEM_PREFIX } from "../core/learn";
import { deleteKnownErrors, lookupNow, selectKnownErrors, verifyNow, type KedbLookup, type KnownErrorRow, type Verification, type VerifyRequest } from "../remediation/kedb";
import { summarizeTelemetry, type Telemetry } from "../core/diagnosis";
import { countDocumentsByKind, deleteDocument, deleteChaosLogs, selectBurstLogs, selectRecentChaosLogs, trimChaosLogs, writeDocument, selectDocument } from "../store/documents";
import { SearchIndex } from "./search-index";
import { broadcast, chatContextOf, closeQuietly, Lease, seedSandbox } from "./sandbox";
import { hasSandboxRun, insertSandboxRun } from "../store/runs";
import { ensureOpenIncident, nextBurstNumber, readBurstNumber, readHealth, readKillSwitch, resolveOpenIncidents, writeHealth, writeKillSwitch } from "../store/state";
import { selectGuardChecks, selectRecentRunIds, selectRunProposal, writeRunProposal } from "../store/audit";
import { deleteChatMessages, insertChatTurn, type AssistantTurn, selectChatHistory, takePendingCommand, writePendingCommand } from "../store/chat";
import type { PendingCommand } from "../core/command";
import { CHAT_HISTORY_ROWS, type ChatContext, type ChatEntry } from "../core/chat";
import { proposedActionOf, type ChaosResult, type ConsoleEvent, type ConsoleState, type DebugStats, type GuardCheck, type ProposalView, type SearchHit } from "../core/console";
import { type Document, type FailureType, type Kind } from "../core/seed";

const SNAPSHOT_LOG_LINES = 60;
const RECENT_RUNS = 8;

export class MyDurableObject extends DurableObject<Env> {
	private index!: SearchIndex;
	private lease!: Lease;
	private expired = false;

	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env);
		// Clients send "ping" to keep sockets alive; the runtime answers without waking the object.
		ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
		// If this throws, the runtime resets the object and the next request tries again.
		// This reruns on every wake from hibernation, so the index rebuild cost scales with stored chaos rows.
		ctx.blockConcurrencyWhile(async () => {
			const started = performance.now();
			const seeded = seedSandbox(ctx.storage);
			this.index = await SearchIndex.open(ctx.storage.sql, started);
			this.lease = await Lease.open(ctx.storage);
			console.log(JSON.stringify({ event: "luxcore_hydrated", seeded, documents: this.index.size(), heapBytes: this.index.heapBytes(), ...this.index.hydration }));
		});
	}

	/** The lease ran out: delete the sandbox and close its consoles. The next use seeds it again, as Reset Demo leaves it. */
	async alarm(): Promise<void> {
		await this.ctx.storage.deleteAll();
		await this.ctx.storage.deleteAlarm();
		this.lease.clear();
		this.expired = true;
		for (const ws of this.ctx.getWebSockets()) closeQuietly(ws, 4001, "sandbox expired");
		console.log(JSON.stringify({ event: "sandbox_expired" }));
	}

	/** Every read and write goes through here: it renews the lease, and re-seeds a sandbox its alarm emptied. */
	private db(): SqlStorage {
		if (this.expired) {
			this.expired = false;
			seedSandbox(this.ctx.storage);
			this.index.rebuild();
		}
		this.lease.renew();
		return this.ctx.storage.sql;
	}

	/** Remembers a run started from this sandbox. Run routes answer 404 for any run this sandbox did not start. */
	recordRun(runId: string): void {
		insertSandboxRun(this.db(), runId, Date.now());
	}

	ownsRun(runId: string): boolean {
		return hasSandboxRun(this.db(), runId);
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
		if (code === 1000 || (code >= 3000 && code <= 4999)) closeQuietly(ws, code, reason);
		else closeQuietly(ws);
	}

	async webSocketError(ws: WebSocket): Promise<void> {
		closeQuietly(ws);
	}

	async upsertDocument(doc: Document): Promise<void> {
		writeDocument(this.db(), doc);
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
		const sql = this.db();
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
		const sql = this.db();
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
		const sql = this.db();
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
		const sql = this.db();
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
		const sql = this.db();
		return summarizeTelemetry(readHealth(sql), selectBurstLogs(sql, readBurstNumber(sql)));
	}

	/** Looks the incident's templates up in the KEDB and records the result under the run's "kedb" phase. */
	lookupKnownError(runId: string, templates: string[]): KedbLookup {
		const sql = this.db();
		const lookup = this.ctx.storage.transactionSync(() => lookupNow(sql, runId, templates, Date.now()));
		this.broadcast({ type: "run", runId });
		return lookup;
	}

	/** Judges the fix from the lines logged after it, once per run, and updates health, the incident and the KEDB. */
	verifyHealing(runId: string, request: VerifyRequest): Verification {
		const sql = this.db();
		const { verification, postmortem } = this.ctx.storage.transactionSync(() => verifyNow(sql, runId, request, Date.now()));
		if (postmortem !== null) this.index.apply([postmortem], []);
		if (!verification.replayed) this.announce([]);
		this.broadcast({ type: "run", runId });
		this.broadcast({ type: "knownErrors" });
		return verification;
	}

	knownErrors(): KnownErrorRow[] {
		return selectKnownErrors(this.db(), false);
	}

	/** A runbook, postmortem or log line with its full body, for the console's document view. */
	document(id: string): Document | null {
		return selectDocument(this.db(), id);
	}

	/** Deletes one generated postmortem (pm-learned-*) from SQLite and the index; Reset Demo keeps them. */
	forgetPostmortem(id: string): "deleted" | "not_found" | "not_generated" {
		if (!id.startsWith(LEARNED_POSTMORTEM_PREFIX)) return "not_generated";
		if (!deleteDocument(this.db(), id)) return "not_found";
		this.index.apply([], [id]);
		this.announce([]);
		return "deleted";
	}

	/** Empties the KEDB. Reset Demo keeps it, so a second press of the same failure takes the fast path. */
	forgetKnownErrors(): number {
		const sql = this.db();
		const deleted = this.ctx.storage.transactionSync(() => deleteKnownErrors(sql));
		this.broadcast({ type: "knownErrors" });
		return deleted;
	}

	/**
	 * Runs the approval policy against live state and records every check under the run's "decide" phase.
	 * The proposal is stored in the same transaction, so a run waiting for approval can show why it proposed its action.
	 */
	decideApproval(runId: string, proposal: ProposalView): RecordedDecision {
		const sql = this.db();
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
		const sql = this.db();
		this.ctx.storage.transactionSync(() => recordApproval(sql, runId, record, Date.now()));
		this.broadcast({ type: "run", runId });
	}

	/** Re-checks the policy against live health and applies the action at most once per run. */
	applyRemediation(runId: string, action: ActionId, approval: Approval): ApplyResult {
		const sql = this.db();
		const result = this.ctx.storage.transactionSync(() => applyNow(sql, runId, action, approval, Date.now()));
		if (result.status === "applied" && !result.replayed) {
			const state = this.state();
			this.broadcast({ type: "health", health: state.health, docCount: state.docCount, byKind: state.byKind });
		}
		this.broadcast({ type: "run", runId });
		return result;
	}

	guardChecks(runId: string): GuardCheck[] {
		return selectGuardChecks(this.db(), runId);
	}

	runProposal(runId: string): ProposalView | null {
		return selectRunProposal(this.db(), runId);
	}

	killSwitch(): boolean {
		return readKillSwitch(this.db());
	}

	/** While on, every action needs a human, whatever its risk attributes. */
	setKillSwitch(on: boolean): boolean {
		writeKillSwitch(this.db(), on);
		this.broadcast({ type: "killSwitch", enabled: on });
		return on;
	}

	/** Everything one chat answer is grounded on. The router calls the model between this and recordChat, so no storage work waits on inference. */
	chatContext(message: string): ChatContext {
		return chatContextOf(this.db(), this.index, message);
	}

	/** Stores a question and its answer as one pair, keeps the newest rows, and pushes the pair to every console. */
	recordChat(message: string, reply: AssistantTurn): ChatEntry[] {
		const sql = this.db();
		const messages = this.ctx.storage.transactionSync(() => insertChatTurn(sql, message, reply, Date.now(), CHAT_HISTORY_ROWS));
		this.broadcast({ type: "chat", replace: false, messages });
		return messages;
	}

	/** Holds a chat approve or reject until the next message. */
	holdChatCommand(pending: PendingCommand): void {
		writePendingCommand(this.db(), pending, Date.now());
	}

	/** Every chat message takes the held command, so only the message right after it can send it. */
	takeChatCommand(): PendingCommand | null {
		const sql = this.db();
		return this.ctx.storage.transactionSync(() => takePendingCommand(sql));
	}

	search(query: string, limit: number, kind: Kind | null): SearchHit[] {
		return this.index.search(query, limit, kind);
	}

	debugStats(): DebugStats {
		return {
			docCount: this.index.size(),
			byKind: countDocumentsByKind(this.db()),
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
		broadcast(this.ctx.getWebSockets(), event);
	}
}

