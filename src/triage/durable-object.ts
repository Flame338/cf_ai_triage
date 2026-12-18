import { DurableObject } from "cloudflare:workers";
import type { ActionId } from "../core/actions";
import { applyNow, decideNow, recordApproval, type Approval, type ApplyResult, type ApprovalRecord, type RecordedDecision } from "../remediation/guard";
import { buildBurst, isSimulatedFailureType, type PostActionScenario } from "../core/chaos";
import { LEARNED_POSTMORTEM_PREFIX } from "../core/learn";
import { deleteKnownErrors, lookupNow, selectKnownErrors, verifyNow, type KedbLookup, type KnownErrorRow, type Verification, type VerifyRequest } from "../remediation/kedb";
import { fallbackNow, poisonKnownError, type Attempt, type FallbackCommand, type FallbackPlan } from "../remediation/fallback";
import { summarizeTelemetry, type Telemetry } from "../core/diagnosis";
import { countDocumentsByKind, deleteDocument, selectBurstLogs, writeDocument, selectDocument } from "../store/documents";
import { observePostActionLines, writePostActionLines } from "./simulator";
import { clearIncidents, openIncident, recordVerifyRequests, settleBreak, touchedByOpened, touchedByReset, type Opened } from "./incident";
import type { TargetError, TargetRequest } from "../core/target-api";
import { SearchIndex } from "./search-index";
import { runEvent, touchedByWrite, WritePath } from "./write-path";
import { Lease } from "../core/lease";
import { chatContextOf, closeQuietly, consoleStateOf, seedSandbox } from "./sandbox";
import { runAutoTriage, type AutoTriageCommand, type AutoTriageReply } from "./auto-triage";
import { runPlayground, type PlaygroundCommand, type PlaygroundReply } from "./playground";
import { nextBurstNumber, readBurstNumber, readHealth, readKillSwitch, writeKillSwitch } from "../store/state";
import { insertSandboxRun, selectGuardChecks, selectSandboxRunStart, selectRunProposal, writeRunProposal } from "../store/audit";
import { insertChatTurn, type AssistantTurn, takePendingCommand, writePendingCommand } from "../store/chat";
import type { PendingCommand } from "../core/command";
import { CHAT_HISTORY_ROWS, type ChatContext, type ChatEntry } from "../core/chat";
import { proposedActionOf, type ChaosResult, type ConsoleEvent, type ConsoleState, type DebugStats, type GuardCheck, type ProposalView, type SearchHit } from "../core/console";
import { type Document, type FailureType, type Kind } from "../core/seed";

export class MyDurableObject extends DurableObject<Env> {
	private index!: SearchIndex;
	private lease!: Lease;
	private writes!: WritePath;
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
			this.writes = new WritePath(ctx.storage, this.index, () => this.touchSandbox(), () => ctx.getWebSockets(), () => this.state());
			console.log(JSON.stringify({ event: "luxcore_hydrated", seeded, documents: this.index.size(), heapBytes: this.index.heapBytes(), ...this.index.hydration }));
		});
	}

	async alarm(): Promise<void> {
		await this.ctx.storage.deleteAll();
		await this.ctx.storage.deleteAlarm();
		this.lease.clear();
		this.expired = true;
		for (const ws of this.ctx.getWebSockets()) closeQuietly(ws, 4001, "sandbox expired");
		console.log(JSON.stringify({ event: "sandbox_expired" }));
	}

	private touchSandbox(): SqlStorage {
		if (this.expired) {
			this.expired = false;
			seedSandbox(this.ctx.storage);
			this.index.rebuild();
		}
		this.lease.renew();
		return this.ctx.storage.sql;
	}

	private read<T>(query: (sql: SqlStorage) => T): T {
		return query(this.touchSandbox());
	}

	recordRun(runId: string): void {
		this.writes.mutate((sql) => insertSandboxRun(sql, runId, Date.now()));
	}

	/** When this sandbox started the run, or null when the run is not this sandbox's. */
	runStartedAt(runId: string): number | null {
		return this.read((sql) => selectSandboxRunStart(sql, runId));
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

	upsertDocument(doc: Document): void {
		this.writes.mutate(
			(sql) => writeDocument(sql, doc),
			() => ({ index: { upsert: [doc], remove: [] } }),
		);
	}

	chaos(failureType: FailureType): ChaosResult {
		const now = Date.now();
		return this.opened(this.writes.commit(
			(sql) => openIncident(sql, failureType, now, (burst) => (isSimulatedFailureType(failureType) ? buildBurst(failureType, burst, now) : [])),
			touchedByOpened,
		));
	}

	settleBreak(burst: number, errors: TargetError[] | null): ChaosResult {
		return this.opened(this.writes.commit((sql) => settleBreak(sql, burst, errors, Date.now()), touchedByOpened));
	}

	/** Writes the lines the simulated system logs after a fix and returns how many; a retry rewrites the same rows. */
	emitPostAction(runId: string, appliedAtMs: number, scenario: PostActionScenario): number {
		return this.writes.mutate(
			(sql) => writePostActionLines(sql, runId, appliedAtMs, scenario),
			(written) => (written.docs.length > 0 ? touchedByWrite(written) : {}),
		).docs.length;
	}

	recordTargetRequests(requests: TargetRequest[]): void {
		this.writes.mutate((sql) => recordVerifyRequests(sql, requests), touchedByWrite);
	}

	observePostAction(appliedAtMs: number) {
		return this.read((sql) => observePostActionLines(sql, appliedAtMs));
	}

	reserveReset(): number {
		return this.writes.mutate(nextBurstNumber);
	}

	/** Unless a break opened after `reserveReset` gave this fence: deletes every chaos row and the chat, resolves the open incident, returns to HEALTHY and rebuilds the index in place, keeping sockets open. */
	reset(fence: number): boolean {
		return this.writes.mutate((sql) => clearIncidents(sql, fence, Date.now()), touchedByReset);
	}

	state(): ConsoleState {
		return this.read((sql) => consoleStateOf(sql, this.index));
	}

	/** Health plus a summary of every log line of the open incident, for the remediation workflow. */
	collectTelemetry(): Telemetry {
		return this.read((sql) => summarizeTelemetry(readHealth(sql), selectBurstLogs(sql, readBurstNumber(sql))));
	}

	/** Looks the incident's templates up in the KEDB and records the result under the run's "kedb" phase. */
	lookupKnownError(runId: string, templates: string[]): KedbLookup {
		return this.writes.mutate(
			(sql) => lookupNow(sql, runId, templates, Date.now()),
			() => ({ events: [runEvent(runId)] }),
		);
	}

	verifyHealing(runId: string, request: VerifyRequest, attempt: Attempt = 1): Verification {
		return this.writes.mutate(
			(sql) => verifyNow(sql, runId, request, Date.now(), attempt),
			({ verification, postmortem }) => ({
				index: postmortem === null ? undefined : { upsert: [postmortem], remove: [] },
				announce: verification.replayed ? undefined : [],
				events: [runEvent(runId), { type: "knownErrors" }],
			}),
		).verification;
	}

	fallback(runId: string, command: FallbackCommand): FallbackPlan | null {
		return this.writes.mutate((sql) => fallbackNow(sql, runId, command, Date.now()), () => ({ events: [runEvent(runId)] }));
	}

	poisonKnownError(id: string): ReturnType<typeof poisonKnownError> {
		return this.writes.mutate((sql) => poisonKnownError(sql, id, Date.now()), (outcome) => (outcome === "poisoned" ? { events: [{ type: "knownErrors" }] } : {}));
	}

	knownErrors(): KnownErrorRow[] {
		return this.read((sql) => selectKnownErrors(sql, false));
	}

	/** A runbook, postmortem or log line with its full body, for the console's document view. */
	document(id: string): Document | null {
		return this.read((sql) => selectDocument(sql, id));
	}

	forgetPostmortem(id: string): "deleted" | "not_found" | "not_generated" {
		if (!id.startsWith(LEARNED_POSTMORTEM_PREFIX)) return "not_generated";
		const deleted = this.writes.mutate(
			(sql) => deleteDocument(sql, id),
			(removed) => (removed ? { index: { upsert: [], remove: [id] }, announce: [] } : {}),
		);
		return deleted ? "deleted" : "not_found";
	}

	/** Empties the KEDB. Reset Sandbox keeps it, so a second press of the same failure takes the fast path. */
	forgetKnownErrors(): number {
		return this.writes.mutate(
			(sql) => deleteKnownErrors(sql),
			() => ({ events: [{ type: "knownErrors" }] }),
		);
	}

	/**
	 * Runs the approval policy against live state and records every check under the run's "decide" phase.
	 * The proposal is stored in the same transaction, so a run waiting for approval can show why it proposed its action.
	 */
	decideApproval(runId: string, proposal: ProposalView, attempt: Attempt = 1): RecordedDecision {
		const action = proposedActionOf(proposal);
		const outcome = action === null ? "needs_human" : "proposed";
		return this.writes.mutate(
			(sql) => {
				const now = Date.now();
				writeRunProposal(sql, runId, proposal, now);
				return decideNow(sql, runId, action, outcome, now, attempt);
			},
			() => ({ events: [runEvent(runId)] }),
		);
	}

	recordApproval(runId: string, record: ApprovalRecord, attempt: Attempt = 1): void {
		this.writes.mutate(
			(sql) => recordApproval(sql, runId, record, Date.now(), attempt),
			() => ({ events: [runEvent(runId)] }),
		);
	}

	/** Re-checks the policy against live health and applies the action at most once per run. */
	applyRemediation(runId: string, action: ActionId, approval: Approval, attempt: Attempt = 1): ApplyResult {
		return this.writes.mutate(
			(sql) => applyNow(sql, runId, action, approval, Date.now(), attempt),
			(result) => ({ announce: result.status === "applied" && !result.replayed ? [] : undefined, events: [runEvent(runId)] }),
		);
	}

	guardChecks(runId: string): GuardCheck[] {
		return this.read((sql) => selectGuardChecks(sql, runId));
	}

	runProposal(runId: string): ProposalView | null {
		return this.read((sql) => selectRunProposal(sql, runId));
	}

	killSwitch(): boolean {
		return this.read(readKillSwitch);
	}

	/** While on, every action needs a human, whatever its risk attributes. */
	setKillSwitch(on: boolean): boolean {
		return this.writes.mutate(
			(sql) => {
				writeKillSwitch(sql, on);
				return on;
			},
			() => ({ events: [{ type: "killSwitch", enabled: on }] }),
		);
	}

	autoTriage(command: AutoTriageCommand): AutoTriageReply { return runAutoTriage(this.writes, command, Date.now()); }

	playground(command: PlaygroundCommand): PlaygroundReply { return runPlayground(this.writes, (q) => this.read(q), command, Date.now()); }

	chatContext(message: string): ChatContext {
		return this.read((sql) => chatContextOf(sql, this.index, message));
	}

	/** Stores a question and its answer as one pair, keeps the newest rows, and pushes the pair to every console. */
	recordChat(message: string, reply: AssistantTurn): ChatEntry[] {
		return this.writes.mutate(
			(sql) => insertChatTurn(sql, message, reply, Date.now(), CHAT_HISTORY_ROWS),
			(messages) => ({ events: [{ type: "chat", replace: false, messages }] }),
		);
	}

	/** Holds a chat approve or reject until the next message. */
	holdChatCommand(pending: PendingCommand): void {
		this.writes.mutate((sql) => writePendingCommand(sql, pending, Date.now()));
	}

	/** Every chat message takes the held command, so only the message right after it can send it. */
	takeChatCommand(): PendingCommand | null {
		return this.writes.mutate((sql) => takePendingCommand(sql));
	}

	search(query: string, limit: number, kind: Kind | null): SearchHit[] {
		this.touchSandbox();
		return this.index.search(query, limit, kind);
	}

	debugStats(): DebugStats {
		return this.read((sql) => ({ docCount: this.index.size(), byKind: countDocumentsByKind(sql), heapBytes: this.index.heapBytes(), ...this.index.hydration }));
	}

	private opened({ result, state }: { result: Opened; state: ConsoleState | null }): ChaosResult {
		if (!result.ok) return result;
		return { ok: true, burst: result.burst, lines: result.docs.length, state: state ?? this.state() };
	}
}
