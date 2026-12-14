export function insertSandboxRun(sql: SqlStorage, runId: string, nowMs: number): void {
	sql.exec("INSERT OR IGNORE INTO sandbox_runs (run_id, created_at) VALUES (?, ?)", runId, nowMs);
}

/** When this sandbox started the run, or null when it never started it. */
export function selectSandboxRunStart(sql: SqlStorage, runId: string): number | null {
	return sql.exec<{ created_at: number }>("SELECT created_at FROM sandbox_runs WHERE run_id = ?", runId).toArray()[0]?.created_at ?? null;
}
