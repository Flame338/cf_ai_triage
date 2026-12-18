import { createUIMessageStream, createUIMessageStreamResponse, streamText, type LanguageModel, type UIMessage } from "ai";
import { estimateNeurons } from "../core/budget";
import { buildChatPrompt, CHAT_MAX_TOKENS, CHAT_TEMPERATURE, citableIds, citedSources, MODEL_UNAVAILABLE, verifyCitations, type Grounding, type VerifiedReply } from "../core/chat";
import type { PendingCommand } from "../core/command";
import type { Evidence } from "../core/diagnosis";
import { decodeChatStreamRequest, decodeModelText, type SessionId } from "../core/boundaries";
import { admitAi } from "./admission";
import { readJson } from "./body";
import { answerChatCommand } from "./chat-command";
import { triage, waitingRuns } from "./runs";

export type ChatUIMessage = UIMessage<never, { grounding: Grounding }>;

const TEXT_ID = "answer";

/**
 * POST /api/chat/stream. Streams one assistant message: text deltas followed by a `data-grounding`
 * part once citations are verified and the turn is stored. Failed model calls store nothing.
 */
export async function streamChat(request: Request, env: Env, sid: SessionId, model: LanguageModel): Promise<Response> {
	const body = await readJson(request, decodeChatStreamRequest);
	if (!body.ok) return Response.json({ error: body.error }, { status: 400 });
	const { message, approver } = body.value;
	const stub = triage(env, sid);

	const command = await answerChatCommand(env, sid, message, approver);
	if (command !== null) {
		return streamResponse(async (writer) => {
			writer.write({ type: "text-start", id: TEXT_ID });
			writer.write({ type: "text-delta", id: TEXT_ID, delta: command.reply });
			writer.write({ type: "text-end", id: TEXT_ID });
			const grounding = await record(stub, message, { reply: command.reply, citedIds: [], droppedIds: [] }, [], command.held, command.sent);
			writer.write({ type: "data-grounding", data: grounding });
			writer.write({ type: "finish" });
		});
	}

	const [context, waiting] = await Promise.all([stub.chatContext(message), waitingRuns(env, sid)]);
	const prompt = buildChatPrompt(context, message, waiting);
	const admission = await admitAi(env, estimateNeurons(prompt, CHAT_MAX_TOKENS));
	if (!admission.admitted) return admission.response;

	const [system, ...turns] = prompt;
	return streamResponse(async (writer) => {
		let decoded: ReturnType<typeof decodeModelText>;
		try {
			const result = streamText({ model, system: system.content, messages: turns, temperature: CHAT_TEMPERATURE, maxOutputTokens: CHAT_MAX_TOKENS, maxRetries: 0 });
			writer.write({ type: "text-start", id: TEXT_ID });
			let text = "";
			for await (const part of result.stream) {
				if (part.type === "text-delta") {
					text += part.text;
					writer.write({ type: "text-delta", id: TEXT_ID, delta: part.text });
				} else if (part.type === "error") {
					throw part.error;
				}
			}
			decoded = decodeModelText(text);
		} catch (error) {
			decoded = { ok: false, error: error instanceof Error ? error.message : String(error) };
		}
		if (!decoded.ok) {
			console.error(JSON.stringify({ event: "chat_model_failed", error: decoded.error }));
			writer.write({ type: "error", errorText: MODEL_UNAVAILABLE });
			return;
		}
		writer.write({ type: "text-end", id: TEXT_ID });
		const answer = verifyCitations(decoded.value, citableIds(context));
		const grounding = await record(stub, message, answer, citedSources(context, answer.citedIds), null, false);
		writer.write({ type: "data-grounding", data: grounding });
		writer.write({ type: "finish" });
	});
}

function streamResponse(run: (writer: Parameters<Parameters<typeof createUIMessageStream<ChatUIMessage>>[0]["execute"]>[0]["writer"]) => Promise<void>): Response {
	const stream = createUIMessageStream<ChatUIMessage>({
		onError: (error) => {
			console.error(JSON.stringify({ event: "chat_stream_failed", error: error instanceof Error ? error.message : String(error) }));
			return "chat failed; try again shortly";
		},
		execute: async ({ writer }) => {
			writer.write({ type: "start" });
			await run(writer);
		},
	});
	return createUIMessageStreamResponse({ stream });
}

async function record(stub: ReturnType<typeof triage>, message: string, answer: VerifiedReply, sources: Evidence[], held: PendingCommand | null, sent: boolean): Promise<Grounding> {
	const messages = await stub.recordChat(message, { answer, sources, held });
	return { reply: answer.reply, citedIds: answer.citedIds, droppedIds: answer.droppedIds, sources, held, sent, entryId: messages[messages.length - 1].id };
}
