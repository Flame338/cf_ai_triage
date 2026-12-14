import { charge } from "../core/budget";

const BUDGET_SCHEMA = `
CREATE TABLE IF NOT EXISTS ai_budget (
	day     TEXT PRIMARY KEY,
	neurons INTEGER NOT NULL
);
`;

export function migrateBudget(sql: SqlStorage): void {
	sql.exec(BUDGET_SCHEMA);
}

export function deleteDaysBefore(sql: SqlStorage, day: string): void {
	sql.exec("DELETE FROM ai_budget WHERE day < ?", day);
}

export function chargeDay(sql: SqlStorage, day: string, neurons: number, cap: number): { ok: boolean; used: number } {
	const rows = sql.exec<{ neurons: number }>("SELECT neurons FROM ai_budget WHERE day = ?", day).toArray();
	const result = charge(rows.length === 0 ? 0 : rows[0].neurons, neurons, cap);
	if (!result.ok) return result;
	sql.exec("INSERT INTO ai_budget (day, neurons) VALUES (?, ?) ON CONFLICT (day) DO UPDATE SET neurons = excluded.neurons", day, result.used);
	return result;
}
