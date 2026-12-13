import { decodeCitedIds, decodeSources } from "../core/boundaries";
import type { ChatEntry, VerifiedReply } from "../core/chat";
import type { PendingCommand } from "../core/command";
import type { Evidence } from "../core/diagnosis";

/** The newest `limit` rows, oldest first. */
export function selectChatHistory(sql: SqlStorage, limit: number): ChatEntry[] {
	return sql
		.exec<{ id: number; role: string; content: string; cited_ids: string; dropped_ids: string; sources: string; held_run_id: string | null; held_approved: number | null; created_at: number }>(
			"SELECT id, role, content, cited_ids, dropped_ids, sources, held_run_id, held_approved, created_at FROM (SELECT * FROM chat_messages ORDER BY id DESC LIMIT ?) ORDER BY id",
			limit,
		)
		.toArray()
		.map((row) => ({
			id: row.id,
			role: row.role === "user" ? "user" : "assistant",
			content: row.content,
			citedIds: decodeCitedIds(row.cited_ids),
			droppedIds: decodeCitedIds(row.dropped_ids),
			sources: decodeSources(row.sources),
			held: row.held_run_id === null || row.held_approved === null ? null : { runId: row.held_run_id, approved: row.held_approved === 1 },
			createdAtMs: row.created_at,
		}));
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

/** The assistant side of a turn: the verified answer, the documents it cites, and any command it holds. */
export interface AssistantTurn {
	answer: VerifiedReply;
	sources: Evidence[];
	held: PendingCommand | null;
}

/** Appends the question and its answer, then drops the oldest rows past `keep`. Call inside a transaction. */
export function insertChatTurn(sql: SqlStorage, message: string, reply: AssistantTurn, nowMs: number, keep: number): ChatEntry[] {
	const insert = (entry: Omit<ChatEntry, "id" | "createdAtMs">): ChatEntry => {
		const { id } = sql
			.exec<{ id: number }>(
				"INSERT INTO chat_messages (role, content, cited_ids, dropped_ids, sources, held_run_id, held_approved, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id",
				entry.role,
				entry.content,
				JSON.stringify(entry.citedIds),
				JSON.stringify(entry.droppedIds),
				JSON.stringify(entry.sources),
				entry.held?.runId ?? null,
				entry.held === null ? null : entry.held.approved ? 1 : 0,
				nowMs,
			)
			.one();
		return { ...entry, id, createdAtMs: nowMs };
	};
	const turn = [
		insert({ role: "user", content: message, citedIds: [], droppedIds: [], sources: [], held: null }),
		insert({ role: "assistant", content: reply.answer.reply, citedIds: reply.answer.citedIds, droppedIds: reply.answer.droppedIds, sources: reply.sources, held: reply.held }),
	];
	sql.exec("DELETE FROM chat_messages WHERE id NOT IN (SELECT id FROM chat_messages ORDER BY id DESC LIMIT ?)", keep);
	return turn;
}
