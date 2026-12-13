import type { Health } from "./chaos";
import type { LogLine } from "./schema";
import type { FailureType, Kind } from "./seed";

/** What the Durable Object hands to the router and the console: search hits, stats, state and WebSocket events. */

export interface SearchHit {
	rank: number;
	id: string;
	kind: Kind;
	failure_type: FailureType | null;
	title: string;
	score: number;
	snippet: string;
}

export interface DebugStats {
	/** Documents in the LuxCore index; byKind counts SQLite rows, so the two disagree if the index drifts. */
	docCount: number;
	byKind: Record<Kind, number>;
	hydrateMs: number;
	heapBytes: number;
	hydratedAt: string;
}

export interface ConsoleState {
	health: Health;
	docCount: number;
	byKind: Record<Kind, number>;
	/** The newest chaos log lines, oldest first. */
	logs: LogLine[];
}

export type ConsoleEvent =
	| { type: "snapshot"; state: ConsoleState }
	| { type: "health"; health: Health; docCount: number }
	| { type: "logs"; replace: boolean; lines: LogLine[] };

export type ChaosResult = { ok: true; burst: number; lines: number; state: ConsoleState } | { ok: false; health: Health };
