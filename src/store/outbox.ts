import { decodeRollbackPlan, type RollbackPlan } from "../core/cloudflare-api";
import { decodeEffectReceipt, effectKey, type Effect, type EffectReceipt } from "../core/effects";

/**
 * The transactional outbox: applyNow writes one row per effect in the same transaction that records the remediation,
 * so an effect a target performs is always one the guard allowed. A target that cannot pass an idempotency key to the
 * system it changes writes its plan here once, before it acts, and its receipt once, after.
 */
export interface OutboxRow {
	key: string;
	plan: RollbackPlan | null;
	receipt: EffectReceipt | null;
}

export type OutboxCommand = { op: "read"; key: string } | { op: "plan"; key: string; plan: RollbackPlan } | { op: "settle"; key: string; receipt: EffectReceipt };

export function insertOutbox(sql: SqlStorage, effect: Effect, nowMs: number): void {
	sql.exec("INSERT OR IGNORE INTO effect_outbox (key, run_id, action_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)", effectKey(effect), effect.runId, effect.actionId, nowMs, nowMs);
}

/** Plan and receipt are each written once: a replay that computes another keeps the first. */
export function runOutbox(sql: SqlStorage, command: OutboxCommand, nowMs: number): OutboxRow | null {
	if (command.op === "plan") {
		sql.exec("UPDATE effect_outbox SET plan = ?, updated_at = ? WHERE key = ? AND plan IS NULL", JSON.stringify(command.plan), nowMs, command.key);
	} else if (command.op === "settle") {
		sql.exec("UPDATE effect_outbox SET receipt = ?, updated_at = ? WHERE key = ? AND receipt IS NULL", JSON.stringify(command.receipt), nowMs, command.key);
	}
	const rows = sql.exec<{ plan: string | null; receipt: string | null }>("SELECT plan, receipt FROM effect_outbox WHERE key = ?", command.key).toArray();
	if (rows.length === 0) return null;
	const [row] = rows;
	return {
		key: command.key,
		plan: row.plan === null ? null : decodeRollbackPlan(JSON.parse(row.plan)),
		receipt: row.receipt === null ? null : decodeEffectReceipt(JSON.parse(row.receipt)),
	};
}
