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
const USAGE = 'To answer a run waiting for approval, send only "/approve [run id]" or "/reject [run id]". Nothing was held or sent.';

export const NOTHING_TO_CONFIRM = 'Nothing is waiting for "confirm", so nothing was sent. Send "approve <run id>" or "reject <run id>" first.';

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
	const matches = waiting.filter((run) => run.id.toLowerCase().startsWith(prefix));
	if (matches.length === 0) {
		const none = prefix === "" ? "No run is waiting for approval." : `No run waiting for approval has an id starting with "${command.prefix}".`;
		return { pending: null, reply: `${none} Nothing was held or sent.` };
	}
	if (matches.length > 1) {
		const which = prefix === "" ? `${matches.length} runs are waiting` : `"${command.prefix}" matches ${matches.length} waiting runs`;
		return { pending: null, reply: `${which} (${matches.map((run) => run.id).join(", ")}). Send more of the id. Nothing was held or sent.` };
	}
	const [run] = matches;
	const verb = command.approved ? "Approve" : "Reject";
	const reasons = run.failedChecks.length === 0 ? "none recorded" : run.failedChecks.map((c) => `${c.name}: ${c.detail}`).join("; ");
	return {
		pending: { runId: run.id, approved: command.approved },
		reply: `${verb} run ${run.id}, action ${run.actionId} (${ACTIONS[run.actionId].label})? The policy held it for a human because of these failed checks: ${reasons}. Send "confirm" to ${verb.toLowerCase()} it; any other message cancels.`,
	};
}

export function sentReply(pending: PendingCommand): string {
	return pending.approved
		? `Sent the approval for run ${pending.runId}. The run re-checks live health before it applies the action.`
		: `Sent the rejection for run ${pending.runId}. The run makes no change.`;
}
