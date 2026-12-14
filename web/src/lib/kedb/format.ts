import { ACTIONS } from "../../../../src/core/actions.ts";
import { postmortemId } from "../../../../src/core/learn.ts";
import type { ActionId, KnownError } from "#lib/types.ts";

export const actionLabel = (id: ActionId): string => ACTIONS[id].label;

export const clock = (ms: number): string => new Date(ms).toLocaleTimeString([], { hour12: false });
export const stamp = (ms: number): string => new Date(ms).toLocaleString([], { hour12: false, dateStyle: "medium", timeStyle: "medium" });

export function successRate(ke: KnownError): number | null {
	const total = ke.verifiedCount + ke.failedCount;
	return total === 0 ? null : ke.verifiedCount / total;
}

export function ownPostmortemId(ke: KnownError): string | null {
	return ke.id.startsWith("ke-") ? postmortemId(ke.id) : null;
}
