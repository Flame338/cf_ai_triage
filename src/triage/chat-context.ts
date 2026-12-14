import { CHAT_HISTORY_ROWS, CHAT_POSTMORTEMS, CHAT_RUNBOOKS, chatSearchQuery, withNewestLearned, type ChatContext } from "../core/chat";
import { evidenceOf } from "../core/console";
import type { Evidence } from "../core/diagnosis";
import type { Kind } from "../core/seed";
import { selectLatestRunOutcome } from "../store/audit";
import { selectChatHistory } from "../store/chat";
import { selectNewestLearnedPostmortem } from "../store/documents";
import { readHealth, readNewestIncidentFailureType } from "../store/state";
import type { SearchIndex } from "./search-index";

export function buildChatContext(sql: SqlStorage, index: SearchIndex, message: string): ChatContext {
	const health = readHealth(sql);
	const query = chatSearchQuery(message, health);
	const evidence = (kind: Kind, limit: number): Evidence[] => (query === "" ? [] : index.search(query, limit, kind).map(evidenceOf));
	const failureType = health.failureType ?? readNewestIncidentFailureType(sql);
	const learned = failureType === null ? null : selectNewestLearnedPostmortem(sql, failureType);
	const newest: Evidence | null =
		learned === null ? null : { id: learned.id, kind: learned.kind, failureType: learned.failureType, title: learned.title, snippet: index.snippet(learned, query) };
	return {
		health,
		runbooks: evidence("runbook", CHAT_RUNBOOKS),
		postmortems: withNewestLearned(evidence("postmortem", CHAT_POSTMORTEMS), newest, CHAT_POSTMORTEMS),
		lastRun: selectLatestRunOutcome(sql),
		history: selectChatHistory(sql, CHAT_HISTORY_ROWS),
	};
}
