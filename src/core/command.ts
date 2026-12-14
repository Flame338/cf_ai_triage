import { ACTIONS, type ActionId } from "./actions";
import { proposedActionOf, type GuardCheck, type RunView } from "./console";

export const CHAT_APPROVER = "chat";

export interface WaitingRun {
	id: string;
	actionId: ActionId;
	failedChecks: GuardCheck[];
}

export interface PendingCommand {
	runId: string;
	approved: boolean;
}

export type ChatCommand =
	| { kind: "none" }
	| { kind: "malformed"; reply: string }
	| { kind: "command"; approved: boolean; prefix: string };

export interface HeldCommand {
	pending: PendingCommand | null;
	reply: string;
}

const CONFIRM = "confirm";
const COMMAND = /^(?:\/(approve|reject)(?:\s+([A-Za-z0-9_-]+))?|(approve|reject)\s+([A-Za-z0-9_-]+))$/i;
const STARTS_AS_COMMAND = /^(\/|(approve|reject)\b)/i;
const USAGE = 'To approve or reject a waiting run, send "/approve [run id]" or "/reject [run id]" (leave out the id when only one run is waiting). Nothing was held or sent.';
const SHORT_RUN_ID_MIN = 8;
const SHORT_RUN_ID_KEEP = 12;

export const NOTHING_TO_CONFIRM = 'Nothing is waiting for "confirm", so nothing was sent. Send "/approve" or "/reject" (or "approve <run id>" / "reject <run id>") first.';

export function abbreviateRunId(id: string, peers: readonly string[] = []): string {
	if (id.length <= SHORT_RUN_ID_KEEP) return id;
	const lower = id.toLowerCase();
	const others = peers.map((p) => p.toLowerCase()).filter((p) => p !== lower);
	let len = Math.min(SHORT_RUN_ID_MIN, id.length);
	while (len < id.length && others.some((other) => other.startsWith(lower.slice(0, len)))) len++;
	return id.slice(0, len);
}

export function parseChatCommand(message: string): ChatCommand {
	const match = COMMAND.exec(message);
	if (match !== null) {
		const verb = match[1] ?? match[3];
		return { kind: "command", approved: verb.toLowerCase() === "approve", prefix: match[2] ?? match[4] ?? "" };
	}
	return STARTS_AS_COMMAND.test(message) ? { kind: "malformed", reply: USAGE } : { kind: "none" };
}

export function isConfirm(message: string): boolean {
	return message === CONFIRM;
}

export function isChatCommand(message: string): boolean {
	return isConfirm(message) || parseChatCommand(message).kind !== "none";
}

export function waitingRunOf(run: RunView): WaitingRun | null {
	const actionId = run.proposal === null ? null : proposedActionOf(run.proposal);
	if (!run.awaitingApproval || actionId === null) return null;
	return { id: run.id, actionId, failedChecks: run.guardChecks.filter((c) => c.phase === "decide" && !c.passed) };
}

export function holdChatCommand(command: Extract<ChatCommand, { kind: "command" }>, waiting: readonly WaitingRun[]): HeldCommand {
	const prefix = command.prefix.toLowerCase();
	const allIds = waiting.map((run) => run.id);
	const matches = waiting.filter((run) => run.id.toLowerCase().startsWith(prefix));
	if (matches.length === 0) {
		if (prefix === "") return { pending: null, reply: "No run is waiting for approval. Nothing was held or sent." };
		if (waiting.length === 0) return { pending: null, reply: `No run waiting for approval has an id starting with "${command.prefix}". Nothing was held or sent.` };
		if (waiting.length === 1) {
			const short = abbreviateRunId(waiting[0].id, allIds);
			const verb = command.approved ? "approve" : "reject";
			return { pending: null, reply: `No waiting run starts with "${command.prefix}". Send "/${verb}" or "${verb} ${short}" instead. Nothing was held or sent.` };
		}
		const choices = waiting.map((run) => abbreviateRunId(run.id, allIds)).join(", ");
		return { pending: null, reply: `No waiting run starts with "${command.prefix}" (waiting: ${choices}). Nothing was held or sent.` };
	}
	if (matches.length > 1) {
		const which = prefix === "" ? `${matches.length} runs are waiting` : `"${command.prefix}" matches ${matches.length} waiting runs`;
		return { pending: null, reply: `${which} (${matches.map((run) => abbreviateRunId(run.id, allIds)).join(", ")}). Send more of the id. Nothing was held or sent.` };
	}
	const [run] = matches;
	const short = abbreviateRunId(run.id, allIds);
	const verb = command.approved ? "Approve" : "Reject";
	const reasons = run.failedChecks.length === 0 ? "none recorded" : run.failedChecks.map((c) => `${c.name}: ${c.detail}`).join("; ");
	return {
		pending: { runId: run.id, approved: command.approved },
		reply: `${verb} run ${short} (${ACTIONS[run.actionId].label}, ${run.actionId})? Held by: ${reasons}. Send "confirm" to ${verb.toLowerCase()} it; any other message cancels.`,
	};
}

export function sentReply(pending: PendingCommand): string {
	const short = abbreviateRunId(pending.runId);
	return pending.approved
		? `Sent the approval for run ${short}. The run re-checks live health before it applies the action.`
		: `Sent the rejection for run ${short}. The run makes no change.`;
}
