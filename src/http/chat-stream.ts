import { createUIMessageStream, createUIMessageStreamResponse, streamText, type LanguageModel, type UIMessage } from "ai";
import { CHAT_MAX_TOKENS, CHAT_TEMPERATURE } from "../core/chat";
import type { ChatMessage } from "../core/diagnosis";
import { MODEL_UNAVAILABLE, type Grounding } from "../core/chat-stream";
import { decodeChatStreamRequest, type SessionId } from "../core/boundaries";
import { readJson } from "./body";
import { beginChatTurn } from "./chat-turn";

export type ChatUIMessage = UIMessage<never, { grounding: Grounding }>;

const TEXT_ID = "answer";

/**
 * POST /api/chat/stream. One assistant message per request: a text part (the model's draft token by token, or
 * a command's reply in one piece) and, once the answer is final, a `data-grounding` part. The turn is stored
 * only after that, so a failed model call leaves no half turn.
 */
export async function streamChat(request: Request, env: Env, sid: SessionId, model: LanguageModel): Promise<Response> {
	const body = await readJson(request, decodeChatStreamRequest);
	if (!body.ok) return Response.json({ error: body.error }, { status: 400 });
	const { message, approver } = body.value;
	const turn = await beginChatTurn(env, sid, message, approver);
	if (turn.kind === "refused") return turn.response;

	const stream = createUIMessageStream<ChatUIMessage>({
		onError: (error) => {
			console.error(JSON.stringify({ event: "chat_stream_failed", error: error instanceof Error ? error.message : String(error) }));
			return "chat failed; try again shortly";
		},
		execute: async ({ writer }) => {
			writer.write({ type: "start" });
			if (turn.kind === "command") {
				writer.write({ type: "text-start", id: TEXT_ID });
				writer.write({ type: "text-delta", id: TEXT_ID, delta: turn.reply });
				writer.write({ type: "text-end", id: TEXT_ID });
				const { grounding } = await turn.record();
				writer.write({ type: "data-grounding", data: grounding });
				writer.write({ type: "finish" });
				return;
			}

			const draft = await turn.ask(async ([system, ...turns]: ChatMessage[]) => {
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
				return text;
			});
			if (!draft.ok) {
				writer.write({ type: "error", errorText: MODEL_UNAVAILABLE });
				return;
			}
			writer.write({ type: "text-end", id: TEXT_ID });
			const { grounding } = await draft.record();
			writer.write({ type: "data-grounding", data: grounding });
			writer.write({ type: "finish" });
		},
	});
	return createUIMessageStreamResponse({ stream });
}
