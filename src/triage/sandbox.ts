import { CHAT_EXCERPT_CHARS, CHAT_HISTORY_ROWS, CHAT_POSTMORTEMS, CHAT_RUNBOOKS, chatSearchQuery, withNewestLearned, type ChatContext } from "../core/chat";
import type { ConsoleEvent } from "../core/console";
import type { Evidence } from "../core/diagnosis";
import { renewedLease } from "../core/lease";
import type { Kind } from "../core/seed";
import { buildCorpus } from "../core/real-target";
import { selectLatestRunOutcome } from "../store/audit";
import { selectChatHistory } from "../store/chat";
import { selectNewestLearnedPostmortem, writeDocument } from "../store/documents";
import { migrate } from "../store/schema";
import { readHealth, readNewestIncidentFailureType } from "../store/state";
import type { SearchIndex } from "./search-index";

export class Lease {
	private constructor(
		private readonly storage: DurableObjectStorage,
		private untilMs: number | null,
	) {}

	static async open(storage: DurableObjectStorage): Promise<Lease> {
		return new Lease(storage, await storage.getAlarm());
	}

	renew(): void {
		const next = renewedLease(this.untilMs, Date.now());
		if (next === null) return;
		this.untilMs = next;
		// Not awaited: the output gate holds the reply until the alarm write is durable.
		void this.storage.setAlarm(next);
	}

	clear(): void {
		this.untilMs = null;
	}
}

export function seedSandbox(storage: DurableObjectStorage): number {
	const sql = storage.sql;
	return storage.transactionSync(() => {
		migrate(sql, Date.now());
		if (sql.exec("SELECT 1 FROM documents LIMIT 1").toArray().length > 0) return 0;
		const docs = buildCorpus();
		for (const doc of docs) writeDocument(sql, doc);
		return docs.length;
	});
}

export function chatContextOf(sql: SqlStorage, index: SearchIndex, message: string): ChatContext {
	const health = readHealth(sql);
	const query = chatSearchQuery(message, health);
	const evidence = (kind: Kind, limit: number): Evidence[] =>
		query === "" ? [] : index.search(query, limit, kind, CHAT_EXCERPT_CHARS).map((hit) => ({ id: hit.id, kind: hit.kind, failureType: hit.failure_type, title: hit.title, snippet: hit.snippet }));
	const failureType = health.failureType ?? readNewestIncidentFailureType(sql);
	const learned = failureType === null ? null : selectNewestLearnedPostmortem(sql, failureType);
	const newest: Evidence | null =
		learned === null ? null : { id: learned.id, kind: learned.kind, failureType: learned.failureType, title: learned.title, snippet: index.snippet(learned, query, CHAT_EXCERPT_CHARS) };
	return {
		health,
		runbooks: evidence("runbook", CHAT_RUNBOOKS),
		postmortems: withNewestLearned(evidence("postmortem", CHAT_POSTMORTEMS), newest, CHAT_POSTMORTEMS),
		lastRun: selectLatestRunOutcome(sql),
		history: selectChatHistory(sql, CHAT_HISTORY_ROWS),
	};
}

export function broadcast(sockets: WebSocket[], event: ConsoleEvent): void {
	const message = JSON.stringify(event);
	for (const ws of sockets) {
		try {
			ws.send(message);
		} catch {
			// A socket that is closing cannot be written to; its close event cleans it up.
		}
	}
}

export function closeQuietly(ws: WebSocket, code?: number, reason?: string): void {
	try {
		ws.close(code, reason);
	} catch {
		// Already closed.
	}
}
