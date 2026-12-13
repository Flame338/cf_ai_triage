import type { VerifiedReply } from "./chat";
import type { PendingCommand } from "./command";
import type { Evidence } from "./diagnosis";

/** The error text a client sees when the model call fails; the real error goes to the log. */
export const MODEL_UNAVAILABLE = "the assistant is unavailable; try again shortly";

/**
 * The `data-grounding` part that ends every chat stream, once the answer is final. `reply` is the verified
 * text and replaces whatever draft the client streamed; `entryId` is the stored assistant row.
 */
export interface Grounding extends VerifiedReply {
	sources: Evidence[];
	/** The approve or reject the next "confirm" would send. */
	held: PendingCommand | null;
	/** True when this message delivered an approval answer to a run. */
	sent: boolean;
	entryId: number;
}

export function buildGrounding(answer: VerifiedReply, sources: Evidence[], held: PendingCommand | null, sent: boolean, entryId: number): Grounding {
	return { reply: answer.reply, citedIds: answer.citedIds, droppedIds: answer.droppedIds, sources, held, sent, entryId };
}
