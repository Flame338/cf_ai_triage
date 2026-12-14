import type { UIMessage } from "ai";
import type { ChatEntry, Evidence, PendingCommand } from "#lib/types.ts";

export interface Grounding {
	reply: string;
	citedIds: string[];
	droppedIds: string[];
	sources: Evidence[];
	held: PendingCommand | null;
	sent: boolean;
	entryId: number;
}

export type ChatMessage = UIMessage<never, { grounding: Grounding }>;

export const STATE_ID = "state";

export function groundingOf(message: ChatMessage): Grounding | null {
	for (const part of message.parts) if (part.type === "data-grounding") return part.data;
	return null;
}

export function messageText(message: ChatMessage): string {
	const grounding = groundingOf(message);
	if (grounding) return grounding.reply;
	return message.parts.map((part) => (part.type === "text" ? part.text : "")).join("");
}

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

export function splitCitations(text: string, citedIds: readonly string[]): TextPiece[] {
	const pieces: TextPiece[] = [];
	const known = new Set(citedIds);
	let last = 0;
	for (const match of text.matchAll(/\[([^\[\]\s]+)\]/g)) {
		const id = match[1];
		if (id === undefined || !(known.has(id) || id === STATE_ID)) continue;
		const before = text.slice(last, match.index).trimEnd();
		if (before !== "") pieces.push({ kind: "text", text: before });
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

export function highlight(snippet: string): Highlighted[] {
	return snippet
		.split("**")
		.map((text, index) => ({ text, marked: index % 2 === 1 }))
		.filter((part) => part.text !== "");
}

