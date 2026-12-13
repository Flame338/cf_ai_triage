import { ACTIONS } from "../../../../src/core/actions.ts";
import type { ActionId, KnownError } from "#lib/types.ts";

export const actionLabel = (id: ActionId): string => ACTIONS[id].label;

export const clock = (ms: number): string => new Date(ms).toLocaleTimeString([], { hour12: false });
export const stamp = (ms: number): string => new Date(ms).toLocaleString([], { hour12: false, dateStyle: "medium", timeStyle: "medium" });

/** Verified share of the runs this entry has been judged on, or null before any. */
export function successRate(ke: KnownError): number | null {
	const total = ke.verifiedCount + ke.failedCount;
	return total === 0 ? null : ke.verifiedCount / total;
}

/** The postmortem id a run-created entry (`ke-<runId>`) was born with. Entries a later run merged into hold other runs' postmortems too. */
export function ownPostmortemId(ke: KnownError): string | null {
	return ke.id.startsWith("ke-") ? `pm-learned-${ke.id.slice(3)}` : null;
}
