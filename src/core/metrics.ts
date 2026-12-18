import type { GuardCheck, PhaseView, ProposalView, RunPhase, RunView } from "./console";

export interface RunMetrics {
	totalMs: number | null;
	diagnoseMs: number | null;
	neurons: number;
	phases: Record<RunPhase, number | null>;
}

export interface PathSummary {
	runId: string;
	totalMs: number;
	diagnoseMs: number | null;
	neurons: number;
	phases: Record<RunPhase, number | null>;
	count: number;
	avgTotalMs: number;
}

export interface MttrComparison {
	fast: PathSummary | null;
	slow: PathSummary | null;
	savedMs: number | null;
	speedupRatio: number | null;
	savedNeurons: number | null;
}

export function computeRunMetrics(
	startedAtMs: number | null,
	phases: readonly PhaseView[],
	guardChecks: readonly GuardCheck[],
	proposal: ProposalView | null,
): RunMetrics {
	const phaseDurations: Record<RunPhase, number | null> = {
		logs: null,
		diagnosis: null,
		approval: null,
		apply: null,
		verify: null,
	};
	let maxEndMs: number | null = null;
	for (const p of phases) {
		phaseDurations[p.phase] = p.startMs !== null && p.endMs !== null ? Math.max(0, p.endMs - p.startMs) : null;
		if (p.endMs !== null && (maxEndMs === null || p.endMs > maxEndMs)) {
			maxEndMs = p.endMs;
		}
	}
	const totalMs = startedAtMs !== null && maxEndMs !== null ? Math.max(0, maxEndMs - startedAtMs) : null;
	const kedb = guardChecks.find((c) => c.phase === "kedb");
	const decide = guardChecks.find((c) => c.phase === "decide");
	const diagnoseMs = kedb !== undefined && decide !== undefined ? Math.max(0, decide.createdAtMs - kedb.createdAtMs) : null;
	const neurons = proposal?.source === "llama" ? (proposal.neurons ?? 0) : 0;
	return { totalMs, diagnoseMs, neurons, phases: phaseDurations };
}

function summarizePath(runs: readonly RunView[]): PathSummary | null {
	if (runs.length === 0) return null;
	const latest = runs.reduce((best, r) => ((r.startedAtMs ?? -1) > (best.startedAtMs ?? -1) ? r : best), runs[0]);
	const latestTotal = latest.metrics.totalMs;
	if (latestTotal === null) return null;
	const sum = runs.reduce((acc, r) => acc + (r.metrics.totalMs ?? 0), 0);
	return {
		runId: latest.id,
		totalMs: latestTotal,
		diagnoseMs: latest.metrics.diagnoseMs,
		neurons: latest.metrics.neurons,
		phases: latest.metrics.phases,
		count: runs.length,
		avgTotalMs: Math.round(sum / runs.length),
	};
}

export function compareRuns(runs: readonly RunView[]): MttrComparison {
	const completed = runs.filter((r) => r.status === "complete" && r.metrics.totalMs !== null);
	const fast = summarizePath(completed.filter((r) => r.path === "kedb"));
	const slow = summarizePath(completed.filter((r) => r.path === "llama"));
	if (fast === null || slow === null) {
		return { fast, slow, savedMs: null, speedupRatio: null, savedNeurons: null };
	}
	return {
		fast,
		slow,
		savedMs: slow.totalMs - fast.totalMs,
		speedupRatio: fast.totalMs > 0 ? slow.totalMs / fast.totalMs : null,
		savedNeurons: slow.neurons - fast.neurons,
	};
}
