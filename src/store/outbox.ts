import { decodeRollbackPlan, type RollbackPlan } from "../core/cloudflare-api";
import { decodeEffectReceipt, effectKey, type Effect, type EffectReceipt } from "../core/effects";

export interface OutboxRow {
	key: string;
	plan: RollbackPlan | null;
	receipt: EffectReceipt | null;
}

export type OutboxCommand = { op: "read"; key: string } | { op: "plan_once"; key: string; plan: RollbackPlan } | { op: "settle_once"; key: string; receipt: EffectReceipt };

export function insertOutbox(sql: SqlStorage, effect: Effect, nowMs: number): void {
	sql.exec("INSERT OR IGNORE INTO effect_outbox (key, run_id, action_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)", effectKey(effect), effect.runId, effect.actionId, nowMs, nowMs);
}

export function runOutbox(sql: SqlStorage, command: OutboxCommand, nowMs: number): OutboxRow | null {
	if (command.op === "plan_once") planOutboxOnce(sql, command.key, command.plan, nowMs);
	if (command.op === "settle_once") settleOutboxOnce(sql, command.key, command.receipt, nowMs);
	return selectOutbox(sql, command.key);
}

function planOutboxOnce(sql: SqlStorage, key: string, plan: RollbackPlan, nowMs: number): void {
	sql.exec("UPDATE effect_outbox SET plan = ?, updated_at = ? WHERE key = ? AND plan IS NULL", JSON.stringify(plan), nowMs, key);
}

function settleOutboxOnce(sql: SqlStorage, key: string, receipt: EffectReceipt, nowMs: number): void {
	sql.exec("UPDATE effect_outbox SET receipt = ?, updated_at = ? WHERE key = ? AND receipt IS NULL", JSON.stringify(receipt), nowMs, key);
}

function selectOutbox(sql: SqlStorage, key: string): OutboxRow | null {
	const rows = sql.exec<{ plan: string | null; receipt: string | null }>("SELECT plan, receipt FROM effect_outbox WHERE key = ?", key).toArray();
	if (rows.length === 0) return null;
	const [row] = rows;
	return {
		key,
		plan: row.plan === null ? null : decodeRollbackPlan(JSON.parse(row.plan)),
		receipt: row.receipt === null ? null : decodeEffectReceipt(JSON.parse(row.receipt)),
	};
}
