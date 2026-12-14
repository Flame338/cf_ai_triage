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

/** Charges a call to `day` if it fits under `cap`, dropping earlier days. Writes nothing when it refuses. */
export function chargeDay(sql: SqlStorage, day: string, neurons: number, cap: number): { ok: boolean; used: number } {
	const rows = sql.exec<{ neurons: number }>("SELECT neurons FROM ai_budget WHERE day = ?", day).toArray();
	const result = charge(rows.length === 0 ? 0 : rows[0].neurons, neurons, cap);
	if (!result.ok) return result;
	if (rows.length === 0) sql.exec("DELETE FROM ai_budget WHERE day < ?", day);
	sql.exec("INSERT INTO ai_budget (day, neurons) VALUES (?, ?) ON CONFLICT (day) DO UPDATE SET neurons = excluded.neurons", day, result.used);
	return result;
}
