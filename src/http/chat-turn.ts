import { estimateNeurons } from "../core/budget";
import { buildChatPrompt, CHAT_MAX_TOKENS, citableIds, citedSources, verifyCitations, type ChatContext, type ChatEntry, type VerifiedReply } from "../core/chat";
import type { Grounding } from "../core/chat-stream";
import type { PendingCommand } from "../core/command";
import type { ChatMessage, Evidence, ModelRunner } from "../core/diagnosis";
import { decodeModelText, type SessionId } from "../core/boundaries";
import { admitAi } from "./admission";
import { answerChatCommand } from "./chat-command";
import { triage, waitingRuns } from "./runs";

export interface RecordedTurn {
	grounding: Grounding;
	messages: ChatEntry[];
}

export type Draft = { ok: true; record: () => Promise<RecordedTurn> } | { ok: false };

export type ChatTurn =
	| { kind: "refused"; response: Response }
	| { kind: "command"; reply: string; record: () => Promise<RecordedTurn> }
	| { kind: "model"; ask: (run: ModelRunner) => Promise<Draft> };

type Stub = ReturnType<typeof triage>;

export async function beginChatTurn(env: Env, sid: SessionId, message: string, approver: string | null): Promise<ChatTurn> {
	const stub = triage(env, sid);
	const command = await answerChatCommand(env, sid, message, approver);
	if (command !== null) {
		const answer = { reply: command.reply, citedIds: [], droppedIds: [] };
		return { kind: "command", reply: command.reply, record: () => record(stub, message, answer, [], command.held, command.sent) };
	}

	const [context, waiting] = await Promise.all([stub.chatContext(message), waitingRuns(env, sid)]);
	const prompt = buildChatPrompt(context, message, waiting);
	const admission = await admitAi(env, estimateNeurons(prompt, CHAT_MAX_TOKENS));
	if (!admission.admitted) return { kind: "refused", response: admission.response };
	return { kind: "model", ask: (run) => ask(stub, message, context, prompt, run) };
}

async function ask(stub: Stub, message: string, context: ChatContext, prompt: ChatMessage[], run: ModelRunner): Promise<Draft> {
	let text: ReturnType<typeof decodeModelText>;
	try {
		text = decodeModelText(await run(prompt));
	} catch (error) {
		text = { ok: false, error: error instanceof Error ? error.message : String(error) };
	}
	if (!text.ok) {
		console.error(JSON.stringify({ event: "chat_model_failed", error: text.error }));
		return { ok: false };
	}
	const answer = verifyCitations(text.value, citableIds(context));
	const sources = citedSources(context, answer.citedIds);
	return { ok: true, record: () => record(stub, message, answer, sources, null, false) };
}

async function record(stub: Stub, message: string, answer: VerifiedReply, sources: Evidence[], held: PendingCommand | null, sent: boolean): Promise<RecordedTurn> {
	const messages = await stub.recordChat(message, { answer, sources, held });
	const grounding = { reply: answer.reply, citedIds: answer.citedIds, droppedIds: answer.droppedIds, sources, held, sent, entryId: messages[messages.length - 1].id };
	return { grounding, messages };
}
