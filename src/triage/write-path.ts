import type { ConsoleEvent, ConsoleState } from "../core/console";
import type { Document } from "../core/seed";
import type { Written } from "./simulator";
import type { SearchIndex } from "./search-index";
import { broadcast } from "./sandbox";

export interface Touched {
	index?: "rebuild" | { upsert: Document[]; remove: string[] };
	announce?: Document[];
	events?: readonly ConsoleEvent[] | ((state: ConsoleState) => ConsoleEvent[]);
}

export function runEvent(runId: string): ConsoleEvent {
	return { type: "run", runId };
}

export function touchedByWrite({ docs, trimmed }: Written): Touched {
	return { index: { upsert: docs, remove: trimmed }, announce: docs };
}

export class WritePath {
	constructor(
		private readonly storage: DurableObjectStorage,
		private readonly index: SearchIndex,
		private readonly touch: () => SqlStorage,
		private readonly sockets: () => WebSocket[],
		private readonly state: () => ConsoleState,
	) {}

	mutate<T>(write: (sql: SqlStorage) => T, touched: (result: T) => Touched = () => ({})): T {
		return this.commit(write, touched).result;
	}

	commit<T>(write: (sql: SqlStorage) => T, touched: (result: T) => Touched): { result: T; state: ConsoleState | null } {
		const sql = this.touch();
		const result = this.storage.transactionSync(() => write(sql));
		const { index, announce, events } = touched(result);
		if (index === "rebuild") this.index.rebuild();
		else if (index !== undefined) this.index.apply(index.upsert, index.remove);
		const state = announce === undefined ? null : this.announce(announce);
		if (events !== undefined) {
			const list = typeof events === "function" ? (state === null ? [] : events(state)) : events;
			for (const event of list) broadcast(this.sockets(), event);
		}
		return { result, state };
	}

	private announce(lines: Document[]): ConsoleState {
		const state = this.state();
		broadcast(this.sockets(), { type: "health", health: state.health, docCount: state.docCount, byKind: state.byKind });
		if (lines.length > 0) {
			broadcast(this.sockets(), { type: "logs", replace: false, lines: lines.map(({ id, failureType, title, body, createdAtMs }) => ({ id, failureType, title, body, createdAtMs })) });
		}
		return state;
	}
}
