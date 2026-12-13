import { ACTIONS, type ActionId } from "./actions";
import { proposedActionOf, type GuardCheck, type RunView } from "./console";

/**
 * Approving or rejecting a run from chat. Only a whole message of the form "approve <run id prefix>" or
 * "reject <run id prefix>" is a command, and it is only held until the next message: nothing is sent
 * unless that message is exactly "confirm". The model never reads or decides any of this.
 */

/** The approver chat writes into the approval event, where the console writes a person's name. */
export const CHAT_APPROVER = "chat";

/** A run paused at the approval gate, as chat may name it. */
export interface WaitingRun {
	id: string;
	actionId: ActionId;
	/** The policy's failed checks, which are why the run waits for a human. */
	failedChecks: GuardCheck[];
}

/** An answer chat has echoed back and holds until the next message. */
export interface PendingCommand {
	runId: string;
	approved: boolean;
}

export type ChatCommand =
	/** Not a command; the model answers. */
	| { kind: "none" }
	/** Starts like a command but is not one; nothing is held. */
	| { kind: "malformed"; reply: string }
	| { kind: "command"; approved: boolean; prefix: string };

export interface HeldCommand {
	/** Null when no single waiting run matched, so nothing is held. */
	pending: PendingCommand | null;
	reply: string;
}

const CONFIRM = "confirm";
/** The slash form may leave out the run id, which then matches the one waiting run; the plain words may not. */
const COMMAND = /^(?:\/(approve|reject)(?:\s+([A-Za-z0-9_-]+))?|(approve|reject)\s+([A-Za-z0-9_-]+))$/i;
const STARTS_AS_COMMAND = /^(\/|(approve|reject)\b)/i;
const USAGE = 'To answer a run waiting for approval, send only "/approve [run id]" or "/reject [run id]". Nothing was held or sent.';

export const NOTHING_TO_CONFIRM = 'Nothing is waiting for "confirm", so nothing was sent. Send "approve <run id>" or "reject <run id>" first.';

/** Reads a whole chat message as a command. The message arrives trimmed. */
export function parseChatCommand(message: string): ChatCommand {
	const match = COMMAND.exec(message);
	if (match !== null) {
		const verb = match[1] ?? match[3];
		return { kind: "command", approved: verb.toLowerCase() === "approve", prefix: match[2] ?? match[4] ?? "" };
	}
	return STARTS_AS_COMMAND.test(message) ? { kind: "malformed", reply: USAGE } : { kind: "none" };
}

/** Only this exact message sends a held command; any other message drops it. */
export function isConfirm(message: string): boolean {
	return message === CONFIRM;
}

/** The run a chat command may answer, or null unless it is paused for a human on a proposed action. */
export function waitingRunOf(run: RunView): WaitingRun | null {
	const actionId = run.proposal === null ? null : proposedActionOf(run.proposal);
	if (!run.awaitingApproval || actionId === null) return null;
	return { id: run.id, actionId, failedChecks: run.guardChecks.filter((c) => c.phase === "decide" && !c.passed) };
}

/** Matches the prefix, case-insensitively, against the waiting runs. Only a single match is held, and the reply echoes what "confirm" would send. */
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

/** The reply once a held command was sent. Sending only delivers the answer: the run still re-checks live health before it applies anything. */
export function sentReply(pending: PendingCommand): string {
	return pending.approved
		? `Sent the approval for run ${pending.runId}. The run re-checks live health before it applies the action.`
		: `Sent the rejection for run ${pending.runId}. The run makes no change.`;
}
