import { isFailureType, isHealthStatus } from "../core/boundaries";
import type { Health } from "../core/chaos";
import type { FailureType } from "../core/seed";

export function readHealth(sql: SqlStorage): Health {
	const row = sql.exec<{ status: string; failure_type: string | null; started_at: number }>("SELECT status, failure_type, started_at FROM health WHERE id = 1").one();
	if (!isHealthStatus(row.status)) {
		throw new Error(`Unexpected health status in SQLite: ${row.status}`);
	}
	return { status: row.status, failureType: isFailureType(row.failure_type) ? row.failure_type : null, startedAtMs: row.started_at };
}

export function writeHealth(sql: SqlStorage, health: Health): void {
	sql.exec("UPDATE health SET status = ?, failure_type = ?, started_at = ? WHERE id = 1", health.status, health.failureType, health.startedAtMs);
}

export function readBurstNumber(sql: SqlStorage): number {
	return sql.exec<{ bursts: number }>("SELECT bursts FROM health WHERE id = 1").one().bursts;
}

export function nextBurstNumber(sql: SqlStorage): number {
	return sql.exec<{ bursts: number }>("UPDATE health SET bursts = bursts + 1 WHERE id = 1 RETURNING bursts").one().bursts;
}

export function ensureOpenIncident(sql: SqlStorage, health: Health): string | null {
	if (health.status === "HEALTHY") return null;
	const open = sql.exec<{ id: string }>("SELECT id FROM incidents WHERE resolved_at IS NULL ORDER BY opened_at DESC LIMIT 1").toArray();
	if (open.length > 0) return open[0].id;
	const id = `inc-${health.startedAtMs}`;
	sql.exec(
		"INSERT OR IGNORE INTO incidents (id, status, failure_type, summary, opened_at) VALUES (?, 'open', ?, ?, ?)",
		id,
		health.failureType,
		`${health.failureType ?? "unknown failure"} reported`,
		health.startedAtMs,
	);
	return id;
}

export function readNewestIncidentFailureType(sql: SqlStorage): FailureType | null {
	const rows = sql.exec<{ failure_type: string | null }>("SELECT failure_type FROM incidents ORDER BY opened_at DESC, rowid DESC LIMIT 1").toArray();
	return rows.length > 0 && isFailureType(rows[0].failure_type) ? rows[0].failure_type : null;
}

export function resolveOpenIncidents(sql: SqlStorage, nowMs: number): void {
	sql.exec("UPDATE incidents SET status = 'resolved', resolved_at = ? WHERE resolved_at IS NULL", nowMs);
}

export function readKillSwitch(sql: SqlStorage): boolean {
	return sql.exec<{ kill_switch: number }>("SELECT kill_switch FROM controls WHERE id = 1").one().kill_switch === 1;
}

export function writeKillSwitch(sql: SqlStorage, on: boolean): void {
	sql.exec("UPDATE controls SET kill_switch = ? WHERE id = 1", on ? 1 : 0);
}
