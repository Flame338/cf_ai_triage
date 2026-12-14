import type { SessionId } from "../core/boundaries";
import { CHAT_APPROVER, holdChatCommand, isConfirm, NOTHING_TO_CONFIRM, parseChatCommand, sentReply, type PendingCommand } from "../core/command";
import { sendApproval, triage, waitingRuns } from "./runs";

/** A chat turn the model takes no part in. */
export interface CommandOutcome {
	reply: string;
	held: PendingCommand | null;
	/** Whether this message delivered an approval answer to a run. */
	sent: boolean;
}

/**
 * Takes the held command, which every message does so only the message right after it can send it, and
 * answers the message if it is `confirm` or an approve or reject command. Null means the model answers.
 */
export async function answerChatCommand(env: Env, sid: SessionId, message: string, approver: string | null): Promise<CommandOutcome | null> {
	const stub = triage(env, sid);
	const pending = await stub.takeChatCommand();
	if (isConfirm(message)) {
		if (pending === null) return { reply: NOTHING_TO_CONFIRM, held: null, sent: false };
		const sent = await sendApproval(env, sid, pending.runId, { approved: pending.approved, by: approver ?? CHAT_APPROVER });
		return { reply: sent.ok ? sentReply(pending) : `Nothing was sent: ${sent.error}.`, held: null, sent: sent.ok };
	}
	const command = parseChatCommand(message);
	if (command.kind === "none") return null;
	if (command.kind === "malformed") return { reply: command.reply, held: null, sent: false };
	const held = holdChatCommand(command, await waitingRuns(env, sid));
	if (held.pending !== null) await stub.holdChatCommand(held.pending);
	return { reply: held.reply, held: held.pending, sent: false };
}
