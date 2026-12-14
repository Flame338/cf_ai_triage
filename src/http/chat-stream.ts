import { createUIMessageStream, createUIMessageStreamResponse, streamText, type LanguageModel, type UIMessage } from "ai";
import { buildChatPrompt, CHAT_MAX_TOKENS, CHAT_TEMPERATURE, citableIds, citedSources, verifyCitations, type ChatContext } from "../core/chat";
import { estimateNeurons } from "../core/budget";
import type { ChatMessage } from "../core/diagnosis";
import { buildGrounding, MODEL_UNAVAILABLE, type Grounding } from "../core/chat-stream";
import { decodeChatStreamRequest, decodeModelText, type SessionId } from "../core/boundaries";
import { readJson } from "./body";
import { admitAi } from "./admission";
import { answerChatCommand, type CommandOutcome } from "./chat-command";
import { triage, waitingRuns } from "./runs";

export type ChatUIMessage = UIMessage<never, { grounding: Grounding }>;

const TEXT_ID = "answer";

type Turn = { kind: "command"; outcome: CommandOutcome } | { kind: "model"; context: ChatContext; prompt: ChatMessage[] };

/**
 * POST /api/chat/stream. One assistant message per request: a text part (the model's draft token by token, or
 * a command's reply in one piece) and, once the answer is final, a `data-grounding` part. The turn is stored
 * only after that, so a failed model call leaves no half turn.
 */
export async function streamChat(request: Request, env: Env, sid: SessionId, model: LanguageModel): Promise<Response> {
	const body = await readJson(request, decodeChatStreamRequest);
	if (!body.ok) return Response.json({ error: body.error }, { status: 400 });
	const { message, approver } = body.value;
	const stub = triage(env, sid);
	const outcome = await answerChatCommand(env, sid, message, approver);
	let turn: Turn;
	if (outcome !== null) turn = { kind: "command", outcome };
	else {
		const [context, waiting] = await Promise.all([stub.chatContext(message), waitingRuns(env, sid)]);
		const prompt = buildChatPrompt(context, message, waiting);
		const admission = await admitAi(env, estimateNeurons(prompt, CHAT_MAX_TOKENS));
		if (!admission.admitted) return admission.response;
		turn = { kind: "model", context, prompt };
	}

	const stream = createUIMessageStream<ChatUIMessage>({
		onError: (error) => {
			console.error(JSON.stringify({ event: "chat_stream_failed", error: error instanceof Error ? error.message : String(error) }));
			return "chat failed; try again shortly";
		},
		execute: async ({ writer }) => {
			writer.write({ type: "start" });
			if (turn.kind === "command") {
				const command = turn.outcome;
				writer.write({ type: "text-start", id: TEXT_ID });
				writer.write({ type: "text-delta", id: TEXT_ID, delta: command.reply });
				writer.write({ type: "text-end", id: TEXT_ID });
				const messages = await stub.recordChat(message, { answer: { reply: command.reply, citedIds: [], droppedIds: [] }, sources: [], held: command.held });
				writer.write({ type: "data-grounding", data: buildGrounding({ reply: command.reply, citedIds: [], droppedIds: [] }, [], command.held, command.sent, messages[messages.length - 1].id) });
				writer.write({ type: "finish" });
				return;
			}

			const { context } = turn;
			const [system, ...turns] = turn.prompt;
			let draft = "";
			let failure: string | null = null;
			try {
				const result = streamText({ model, system: system.content, messages: turns, temperature: CHAT_TEMPERATURE, maxOutputTokens: CHAT_MAX_TOKENS, maxRetries: 0 });
				writer.write({ type: "text-start", id: TEXT_ID });
				for await (const part of result.stream) {
					if (part.type === "text-delta") {
						draft += part.text;
						writer.write({ type: "text-delta", id: TEXT_ID, delta: part.text });
					} else if (part.type === "error") {
						throw part.error;
					}
				}
				const text = decodeModelText(draft);
				if (!text.ok) failure = text.error;
			} catch (error) {
				failure = error instanceof Error ? error.message : String(error);
			}
			if (failure !== null) {
				console.error(JSON.stringify({ event: "chat_model_failed", error: failure }));
				writer.write({ type: "error", errorText: MODEL_UNAVAILABLE });
				return;
			}
			writer.write({ type: "text-end", id: TEXT_ID });

			const answer = verifyCitations(draft, citableIds(context));
			const sources = citedSources(context, answer.citedIds);
			const messages = await stub.recordChat(message, { answer, sources, held: null });
			writer.write({ type: "data-grounding", data: buildGrounding(answer, sources, null, false, messages[messages.length - 1].id) });
			writer.write({ type: "finish" });
		},
	});
	return createUIMessageStreamResponse({ stream });
}
