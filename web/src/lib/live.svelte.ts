import { api, ApiError } from "./api.ts";
import type { ChatEntry, ConsoleEvent, ConsoleState, FailureType, Health, Kind, KnownError, LogLine, PostActionScenario, RunStatus, RunView } from "./types.ts";

/** Lines kept in the live log panel. */
const MAX_LINES = 300;
const LIVE_STATUSES: ReadonlySet<RunStatus> = new Set(["queued", "running", "waiting", "paused", "waitingForPause", "rollingBack"]);
const KEEPALIVE_MS = 30_000;
const MAX_RETRY_MS = 15_000;

export const isLive = (run: RunView) => LIVE_STATUSES.has(run.status);

export type Connection = "connecting" | "open" | "closed";

/**
 * The console's one live view of the Durable Object: state from GET /api/state, kept current by the
 * /api/ws event stream, plus the runs and KEDB entries those events say changed. Every route reads it,
 * so the kill switch, health and logs stay the same across tabs.
 */
class LiveConsole {
	health = $state<Health | null>(null);
	docCount = $state(0);
	byKind = $state<Record<Kind, number>>({ runbook: 0, postmortem: 0, log: 0 });
	logs = $state<LogLine[]>([]);
	killSwitch = $state(false);
	chat = $state<ChatEntry[]>([]);
	/** Newest first. */
	runs = $state<RunView[]>([]);
	knownErrors = $state<KnownError[]>([]);
	connection = $state<Connection>("connecting");
	/** One action at a time from the shell controls. */
	busy = $state(false);
	/** The last action's outcome, for the shell's status line. */
	message = $state<{ text: string; error: boolean } | null>(null);
	/** Bumped on every chat event, so a view holding its own copy of the conversation can follow other tabs. */
	chatVersion = $state(0);

	liveRun = $derived(this.runs.find(isLive) ?? null);
	waitingRun = $derived(this.runs.find((run) => run.awaitingApproval) ?? null);
	activeKnownErrors = $derived(this.knownErrors.filter((ke) => ke.status === "active").length);
	verifiedFixes = $derived(this.knownErrors.reduce((sum, ke) => sum + ke.verifiedCount, 0));

	#ws: WebSocket | null = null;
	#retryMs = 1000;
	#reconnectTimer: ReturnType<typeof setTimeout> | null = null;
	#started = false;

	/** Loads everything and opens the socket; safe to call more than once. */
	start() {
		if (this.#started) return;
		this.#started = true;
		// The first request alone: a new visitor's sandbox cookie is minted by it, so every later request and
		// the socket land in that one sandbox instead of each minting its own.
		this.loadAll()
			.catch((error) => this.#say(`State unavailable: ${errorText(error)}`, true))
			.finally(() => this.#connect());
		const recover = () => {
			if (this.connection === "open") return;
			this.#retryMs = 1000;
			this.#connect();
			this.loadAll().catch(() => {});
		};
		window.addEventListener("online", recover);
		document.addEventListener("visibilitychange", () => {
			if (!document.hidden) recover();
		});
	}

	async loadAll() {
		this.#applyState(await api.state());
		await Promise.all([this.loadRuns(), this.loadKnownErrors()]);
	}

	async loadRuns() {
		this.runs = (await api.runs()).runs;
	}

	async loadKnownErrors() {
		this.knownErrors = (await api.knownErrors()).knownErrors;
	}

	async refreshRun(id: string) {
		try {
			const run = await api.run(id);
			const index = this.runs.findIndex((r) => r.id === id);
			if (index === -1) this.runs = [run, ...this.runs];
			else this.runs[index] = run;
		} catch (error) {
			if (error instanceof ApiError && error.status === 404) this.runs = this.runs.filter((r) => r.id !== id);
		}
	}

	// ---------- actions the shell and routes share ----------

	inject(failureType: FailureType) {
		return this.#act(`Injecting ${failureType}`, async () => {
			const result = await api.chaos(failureType);
			this.#applyState(result.state);
			return `Burst ${result.burst}: ${result.lines} ${failureType} lines logged.`;
		});
	}

	reset() {
		return this.#act("Resetting your sandbox", async () => {
			this.#applyState(await api.reset());
			return "Sandbox reset: logs cleared, health back to HEALTHY.";
		});
	}

	setKillSwitch(enabled: boolean) {
		return this.#act(enabled ? "Turning the kill switch on" : "Turning the kill switch off", async () => {
			this.killSwitch = (await api.killSwitch(enabled)).enabled;
			return this.killSwitch ? "Kill switch on: every action needs a human." : "Kill switch off.";
		});
	}

	remediate(scenario: PostActionScenario) {
		return this.#act("Starting a remediation run", async () => {
			const { id } = await api.remediate(scenario);
			await this.refreshRun(id);
			return `Run ${id} started (${scenario}).`;
		});
	}

	answer(runId: string, approved: boolean, by: string) {
		return this.#act(approved ? "Approving" : "Rejecting", async () => {
			await api.answer(runId, approved, by);
			await this.refreshRun(runId);
			return `${approved ? "Approved" : "Rejected"} by ${by}.`;
		});
	}

	forgetKnownErrors() {
		return this.#act("Clearing the KEDB", async () => {
			const { deleted } = await api.forgetKnownErrors();
			await this.loadKnownErrors();
			return `Deleted ${deleted} known error${deleted === 1 ? "" : "s"}.`;
		});
	}

	forgetPostmortem(id: string) {
		return this.#act(`Deleting ${id}`, async () => {
			await api.forgetPostmortem(id);
			return `Deleted ${id}.`;
		});
	}

	async #act(label: string, fn: () => Promise<string>): Promise<boolean> {
		this.busy = true;
		this.#say(`${label}…`);
		try {
			this.#say(await fn());
			return true;
		} catch (error) {
			this.#say(`${label} failed: ${errorText(error)}`, true);
			const health = error instanceof ApiError ? error.data.health : undefined;
			if (isHealth(health)) this.health = health;
			return false;
		} finally {
			this.busy = false;
		}
	}

	#say(text: string, error = false) {
		this.message = { text, error };
	}

	// ---------- state and events ----------

	#applyState(state: ConsoleState) {
		this.health = state.health;
		this.docCount = state.docCount;
		this.byKind = state.byKind;
		this.killSwitch = state.killSwitch;
		this.logs = state.logs.slice(-MAX_LINES);
		this.chat = state.chat;
		this.chatVersion++;
	}

	#applyEvent(event: ConsoleEvent) {
		switch (event.type) {
			case "snapshot":
				this.#applyState(event.state);
				break;
			case "health":
				this.health = event.health;
				this.docCount = event.docCount;
				this.byKind = event.byKind;
				break;
			case "logs": {
				// The POST /api/chaos response may already have delivered this burst.
				const known = event.replace ? new Set<string>() : new Set(this.logs.map((line) => line.id));
				const fresh = event.lines.filter((line) => !known.has(line.id));
				this.logs = (event.replace ? fresh : [...this.logs, ...fresh]).slice(-MAX_LINES);
				break;
			}
			case "killSwitch":
				this.killSwitch = event.enabled;
				break;
			case "run":
				void this.refreshRun(event.runId);
				break;
			case "knownErrors":
				void this.loadKnownErrors();
				break;
			case "chat":
				this.chat = event.replace ? event.messages : [...this.chat.filter((m) => !event.messages.some((n) => n.id === m.id)), ...event.messages];
				this.chatVersion++;
				break;
		}
	}

	#connect() {
		if (this.#reconnectTimer !== null) {
			clearTimeout(this.#reconnectTimer);
			this.#reconnectTimer = null;
		}
		if (this.#ws && (this.#ws.readyState === WebSocket.CONNECTING || this.#ws.readyState === WebSocket.OPEN)) return;
		const proto = location.protocol === "https:" ? "wss:" : "ws:";
		const socket = new WebSocket(`${proto}//${location.host}/api/ws`);
		this.#ws = socket;
		this.connection = "connecting";
		let keepalive: ReturnType<typeof setInterval> | null = null;
		let opened = false;
		socket.addEventListener("open", () => {
			if (this.#ws !== socket) return;
			this.connection = "open";
			this.#retryMs = 1000;
			// Events sent while the socket was down are gone, so read everything again after a drop.
			if (opened) this.loadAll().catch(() => {});
			opened = true;
			keepalive = setInterval(() => socket.readyState === WebSocket.OPEN && socket.send("ping"), KEEPALIVE_MS);
		});
		socket.addEventListener("message", (event) => {
			if (this.#ws !== socket || event.data === "pong") return;
			this.#applyEvent(JSON.parse(event.data));
		});
		socket.addEventListener("close", () => {
			if (keepalive !== null) clearInterval(keepalive);
			if (this.#ws !== socket) return;
			this.#ws = null;
			this.connection = "closed";
			this.#scheduleReconnect();
		});
	}

	#scheduleReconnect() {
		if (this.#reconnectTimer !== null) return;
		const delay = this.#retryMs;
		this.#retryMs = Math.min(this.#retryMs * 2, MAX_RETRY_MS);
		this.#reconnectTimer = setTimeout(() => {
			this.#reconnectTimer = null;
			this.#connect();
		}, delay);
	}
}

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function isHealth(value: unknown): value is Health {
	return typeof value === "object" && value !== null && "status" in value && "startedAtMs" in value;
}

export const live = new LiveConsole();
