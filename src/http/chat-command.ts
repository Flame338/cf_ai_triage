import { CHAT_APPROVER, holdChatCommand, isConfirm, NOTHING_TO_CONFIRM, parseChatCommand, sentReply, type PendingCommand } from "../core/command";
import { sendApproval, triage, waitingRuns } from "./runs";

export interface CommandOutcome {
	reply: string;
	held: PendingCommand | null;
	sent: boolean;
}

export async function answerChatCommand(env: Env, message: string, approver: string | null): Promise<CommandOutcome | null> {
	const stub = triage(env);
	const pending = await stub.takeChatCommand();
	if (isConfirm(message)) {
		if (pending === null) return { reply: NOTHING_TO_CONFIRM, held: null, sent: false };
		const sent = await sendApproval(env, pending.runId, { approved: pending.approved, by: approver ?? CHAT_APPROVER });
		return { reply: sent.ok ? sentReply(pending) : `Nothing was sent: ${sent.error}.`, held: null, sent: sent.ok };
	}
	const command = parseChatCommand(message);
	if (command.kind === "none") return null;
	if (command.kind === "malformed") return { reply: command.reply, held: null, sent: false };
	const held = holdChatCommand(command, await waitingRuns(env));
	if (held.pending !== null) await stub.holdChatCommand(held.pending);
	return { reply: held.reply, held: held.pending, sent: false };
}
