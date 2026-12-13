import { decodeCitedIds } from "../core/boundaries";
import type { ChatEntry, VerifiedReply } from "../core/chat";

/** The newest `limit` rows, oldest first. */
export function selectChatHistory(sql: SqlStorage, limit: number): ChatEntry[] {
	return sql
		.exec<{ id: number; role: string; content: string; cited_ids: string; created_at: number }>(
			"SELECT id, role, content, cited_ids, created_at FROM (SELECT * FROM chat_messages ORDER BY id DESC LIMIT ?) ORDER BY id",
			limit,
		)
		.toArray()
		.map((row) => ({ id: row.id, role: row.role === "user" ? "user" : "assistant", content: row.content, citedIds: decodeCitedIds(row.cited_ids), createdAtMs: row.created_at }));
}

/** Clears the conversation, so the next incident's prompts carry none of the last one's turns. */
export function deleteChatMessages(sql: SqlStorage): void {
	sql.exec("DELETE FROM chat_messages");
}

/** Appends the question and its verified answer, then drops the oldest rows past `keep`. Call inside a transaction. */
export function insertChatTurn(sql: SqlStorage, message: string, answer: VerifiedReply, nowMs: number, keep: number): ChatEntry[] {
	const insert = (role: ChatEntry["role"], content: string, citedIds: string[]): ChatEntry => {
		const { id } = sql.exec<{ id: number }>("INSERT INTO chat_messages (role, content, cited_ids, created_at) VALUES (?, ?, ?, ?) RETURNING id", role, content, JSON.stringify(citedIds), nowMs).one();
		return { id, role, content, citedIds, createdAtMs: nowMs };
	};
	const turn = [insert("user", message, []), insert("assistant", answer.reply, answer.citedIds)];
	sql.exec("DELETE FROM chat_messages WHERE id NOT IN (SELECT id FROM chat_messages ORDER BY id DESC LIMIT ?)", keep);
	return turn;
}
