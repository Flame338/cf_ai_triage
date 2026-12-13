import { decodeCitedIds } from "../core/boundaries";
import type { ChatEntry, VerifiedReply } from "../core/chat";
import type { PendingCommand } from "../core/command";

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

/** Clears the conversation and any held command, so the next incident's prompts carry none of the last one's turns. */
export function deleteChatMessages(sql: SqlStorage): void {
	sql.exec("DELETE FROM chat_messages");
	sql.exec("DELETE FROM chat_pending");
}

/** Holds one approve or reject until the next message, replacing any held before. */
export function writePendingCommand(sql: SqlStorage, pending: PendingCommand, nowMs: number): void {
	sql.exec("INSERT OR REPLACE INTO chat_pending (id, run_id, approved, created_at) VALUES (1, ?, ?, ?)", pending.runId, pending.approved ? 1 : 0, nowMs);
}

/** Removes and returns the held command, so it answers at most one message. Call inside a transaction. */
export function takePendingCommand(sql: SqlStorage): PendingCommand | null {
	const row = sql.exec<{ run_id: string; approved: number }>("SELECT run_id, approved FROM chat_pending WHERE id = 1").toArray()[0];
	sql.exec("DELETE FROM chat_pending");
	return row === undefined ? null : { runId: row.run_id, approved: row.approved === 1 };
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
