/** Remembers that a run was started from this sandbox, so only this sandbox can read or answer it. */
export function insertSandboxRun(sql: SqlStorage, runId: string, nowMs: number): void {
	sql.exec("INSERT OR IGNORE INTO sandbox_runs (run_id, created_at) VALUES (?, ?)", runId, nowMs);
}

export function hasSandboxRun(sql: SqlStorage, runId: string): boolean {
	return sql.exec("SELECT 1 FROM sandbox_runs WHERE run_id = ?", runId).toArray().length > 0;
}
