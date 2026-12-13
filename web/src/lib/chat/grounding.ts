import type { UIMessage } from "ai";
import type { ChatEntry, Evidence, PendingCommand } from "#lib/types.ts";

/** The `data-grounding` part the chat stream ends with (see POST /api/chat/stream). */
export interface Grounding {
	/** The verified text; it replaces the streamed draft. */
	reply: string;
	citedIds: string[];
	/** Ids the model cited that the retrieval never returned; already stripped from `reply`. */
	droppedIds: string[];
	sources: Evidence[];
	/** The approve or reject the next "confirm" would send. */
	held: PendingCommand | null;
	/** True when this message delivered an approval. */
	sent: boolean;
	entryId: number;
}

export type ChatMessage = UIMessage<never, { grounding: Grounding }>;

/** The id a citation uses for a fact read from the live state rather than a document. */
export const STATE_ID = "state";

export function groundingOf(message: ChatMessage): Grounding | null {
	for (const part of message.parts) if (part.type === "data-grounding") return part.data;
	return null;
}

/** What a message shows: the verified reply once it arrived, otherwise the streamed text so far. */
export function messageText(message: ChatMessage): string {
	const grounding = groundingOf(message);
	if (grounding) return grounding.reply;
	return message.parts.map((part) => (part.type === "text" ? part.text : "")).join("");
}

/** The stored conversation as stream-shaped messages, so a reload shows what the stream showed. */
export function fromEntries(entries: ChatEntry[]): ChatMessage[] {
	return entries.map((entry): ChatMessage => {
		const id = `entry-${entry.id}`;
		if (entry.role === "user") return { id, role: "user", parts: [{ type: "text", text: entry.content }] };
		return {
			id,
			role: "assistant",
			parts: [
				{ type: "text", text: entry.content },
				{
					type: "data-grounding",
					data: { reply: entry.content, citedIds: entry.citedIds, droppedIds: entry.droppedIds, sources: entry.sources, held: entry.held, sent: false, entryId: entry.id },
				},
			],
		};
	});
}

export type TextPiece = { kind: "text"; text: string } | { kind: "cite"; id: string };

/** Splits a reply into plain text and the `[id]` citations the verifier kept. A bracket that is not a cited id stays text. */
export function splitCitations(text: string, citedIds: readonly string[]): TextPiece[] {
	const pieces: TextPiece[] = [];
	const known = new Set(citedIds);
	let last = 0;
	for (const match of text.matchAll(/\[([^\[\]\s]+)\]/g)) {
		const id = match[1];
		if (id === undefined || !(known.has(id) || id === STATE_ID)) continue;
		if (match.index > last) pieces.push({ kind: "text", text: text.slice(last, match.index) });
		pieces.push({ kind: "cite", id });
		last = match.index + match[0].length;
	}
	if (last < text.length) pieces.push({ kind: "text", text: text.slice(last) });
	return pieces;
}

export interface Highlighted {
	text: string;
	marked: boolean;
}

/** LuxCore wraps matches in **…**; odd-numbered parts are the matches. */
export function highlight(snippet: string): Highlighted[] {
	return snippet
		.split("**")
		.map((text, index) => ({ text, marked: index % 2 === 1 }))
		.filter((part) => part.text !== "");
}

export function searchHref(id: string): string {
	return `/search?doc=${encodeURIComponent(id)}`;
}
