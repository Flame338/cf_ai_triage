import type { RunStage, RunView, StageState, Verdict } from "#lib/types.ts";

export const STAGE_LABELS: Record<RunStage, string> = {
	telemetry: "Telemetry",
	kedb: "KEDB lookup",
	diagnose: "LuxCore + Llama",
	decide: "Decide",
	approval: "Approval",
	apply: "Apply",
	stabilize: "Stabilize",
	verify: "Verify",
};

/** Checks that hold a run for a human when they fail, as opposed to denying it. */
export const HUMAN_GATES: ReadonlySet<string> = new Set(["reversible", "scope", "kill_switch"]);

export const VERDICT_TEXT: Record<Verdict, string> = {
	verified: "Fix verified: no warnings or errors after the fix. Triage saved it as a known error and wrote a postmortem.",
	failed: "Fix failed: errors continued after the fix. The incident stays open, and a known error that proposed it is demoted.",
	inconclusive: "Inconclusive: nothing was logged after the fix, so a human has to judge it.",
};

/** Keeps an id's readable prefix and cuts its hash or UUID: pm-learned-cf_5440e4986... becomes pm-learned-cf_5440e4.... */
export const shortId = (id: string) => id.replace(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|[0-9a-f]{12,}/g, (hash) => `${hash.slice(0, 6)}…`);

export const seconds = (ms: number) => (ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`);
export const percent = (n: number) => `${Math.round(n * 100)}%`;
export const score = (n: number) => n.toFixed(2);

const pad = (n: number, width = 2) => String(n).padStart(width, "0");
/** HH:MM:SS.mmm in local time. */
export function clockMs(ms: number): string {
	const d = new Date(ms);
	return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
}
export const clock = (ms: number) => clockMs(ms).slice(0, 8);

/** The last word of a log line's title is its level: ERROR, WARN, INFO, HEALED. */
export const levelOf = (title: string) => title.split(" ").pop() ?? "";

/** Time from the first KEDB check to the first decide check: search and diagnosis on the slow path, the lookup alone on the fast one. */
export function diagnoseMs(run: RunView): number | null {
	const lookup = run.guardChecks.find((c) => c.phase === "kedb");
	const decide = run.guardChecks.find((c) => c.phase === "decide");
	return lookup && decide ? decide.createdAtMs - lookup.createdAtMs : null;
}

export const runLabel = (run: RunView) => (run.awaitingApproval ? "needs approval" : run.status);

export const stateOf = (run: RunView | null, stage: RunStage): StageState | null => run?.stages.find((s) => s.stage === stage)?.state ?? null;


