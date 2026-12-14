import type { VerifiedReply } from "./chat";
import type { PendingCommand } from "./command";
import type { Evidence } from "./diagnosis";

export const MODEL_UNAVAILABLE = "the assistant is unavailable; try again shortly";

export interface Grounding extends VerifiedReply {
	sources: Evidence[];
	held: PendingCommand | null;
	sent: boolean;
	entryId: number;
}

export function buildGrounding(answer: VerifiedReply, sources: Evidence[], held: PendingCommand | null, sent: boolean, entryId: number): Grounding {
	return { reply: answer.reply, citedIds: answer.citedIds, droppedIds: answer.droppedIds, sources, held, sent, entryId };
}
