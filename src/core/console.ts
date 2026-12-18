import type { ActionDiffPreview } from "./action-diff";
import type { ActionId } from "./actions";
import type { Health, LogLine } from "./chaos";
import type { ChatEntry } from "./chat";
import type { Evidence } from "./diagnosis";
import { FALLBACK_PHASE, isFallbackPhase, unprefixedPhase } from "./fallback";
import { computeRunMetrics, type RunMetrics } from "./metrics";
import type { FailureType, Kind } from "./seed";

export interface SearchHit {
	rank: number;
	id: string;
	kind: Kind;
	failure_type: FailureType | null;
	title: string;
	score: number;
	snippet: string;
	/** How many matching log lines collapsed into this representative hit, when more than one matched. */
	collapsedCount?: number;
}

export function evidenceOf(hit: SearchHit): Evidence {
	return { id: hit.id, kind: hit.kind, failureType: hit.failure_type, title: hit.title, snippet: hit.snippet };
}

export interface DebugStats {
	docCount: number;
	byKind: Record<Kind, number>;
	hydrateMs: number;
	heapBytes: number;
	hydratedAt: string;
}

export interface ConsoleState {
	health: Health;
	docCount: number;
	byKind: Record<Kind, number>;
	logs: LogLine[];
	killSwitch: boolean;
	autoTriage: AutoTriageView;
	runIds: string[];
	chat: ChatEntry[];
}

/** Whether a firing SLO burn-rate alert starts a remediation run by itself, and the last run it started. */
export interface AutoTriageView {
	enabled: boolean;
	lastRun: { runId: string; burst: number; atMs: number } | null;
}

export type ConsoleEvent =
	| { type: "snapshot"; state: ConsoleState }
	| { type: "health"; health: Health; docCount: number; byKind: Record<Kind, number> }
	| { type: "logs"; replace: boolean; lines: LogLine[] }
	| { type: "killSwitch"; enabled: boolean }
	| { type: "autoTriage"; autoTriage: AutoTriageView }
	| { type: "run"; runId: string }
	| { type: "knownErrors" }
	| { type: "chat"; replace: boolean; messages: ChatEntry[] };

export type ChaosResult = { ok: true; burst: number; lines: number; state: ConsoleState } | { ok: false; health: Health };

export interface GuardCheck {
	phase: string;
	name: string;
	passed: boolean;
	detail: string;
	createdAtMs: number;
}

export type RunStatus = "queued" | "running" | "paused" | "errored" | "terminated" | "complete" | "waiting" | "waitingForPause" | "rollingBack" | "unknown";

const RUN_STAGES = ["telemetry", "kedb", "diagnose", "decide", "approval", "apply", "stabilize", "verify"] as const;
export type RunStage = (typeof RUN_STAGES)[number];
export type StageState = "done" | "failed" | "active" | "pending" | "skipped";

/** The five steps the console shows: each groups the stages it covers and ends at the last guard check of its phases. */
export type RunPhase = "logs" | "diagnosis" | "approval" | "apply" | "verify";
const RUN_PHASES: readonly { phase: RunPhase; stages: readonly RunStage[]; checks: readonly string[] }[] = [
	{ phase: "logs", stages: ["telemetry", "kedb"], checks: ["kedb"] },
	{ phase: "diagnosis", stages: ["diagnose", "decide"], checks: ["decide"] },
	{ phase: "approval", stages: ["approval"], checks: ["approval"] },
	{ phase: "apply", stages: ["apply"], checks: ["apply"] },
	{ phase: "verify", stages: ["stabilize", "verify"], checks: ["verify"] },
];

/** A phase's span, in epoch ms. `endMs` is null while the phase runs; both are null when it never ran. */
export interface PhaseView {
	phase: RunPhase;
	state: StageState;
	startMs: number | null;
	endMs: number | null;
}

export type ProposalView =
	| { source: "kedb"; knownErrorId: string; actionId: ActionId; overlap: { jaccard: number; containment: number } }
	| {
			source: "llama";
			query: string;
			evidence: string[];
			neurons?: number;
			outcome:
				| { status: "proposed"; actionId: ActionId; summary: string; rootCause: string; rationale: string; confidence: number; attempts: number }
				| { status: "needs_human"; reason: string; errors: string[]; attempts: number };
	  };

export function proposedActionOf(proposal: ProposalView): ActionId | null {
	if (proposal.source === "kedb") return proposal.actionId;
	return proposal.outcome.status === "proposed" ? proposal.outcome.actionId : null;
}

export interface FallbackView {
	demoted: string;
	compensation: { passed: boolean; detail: string } | null;
	state: "retrying" | "escalated";
	detail: string;
}

export interface RunView {
	id: string;
	status: RunStatus;
	path: "kedb" | "llama" | null;
	fallback: FallbackView | null;
	decision: GuardCheck[];
	stages: { stage: RunStage; state: StageState }[];
	phases: PhaseView[];
	/** When this sandbox started the run; null for a run recorded before start times were kept. */
	startedAtMs: number | null;
	awaitingApproval: boolean;
	proposal: ProposalView | null;
	metrics: RunMetrics;
	actionDiff: ActionDiffPreview | null;
	stabilizeEndsAtMs: number | null;
	guardChecks: GuardCheck[];
	output: unknown;
	error: string | null;
}

const LIVE: ReadonlySet<RunStatus> = new Set(["queued", "running", "waiting", "paused", "waitingForPause", "rollingBack"]);

function foldStates(states: StageState[]): StageState {
	if (states.includes("failed")) return "failed";
	if (states.includes("active")) return "active";
	if (states.every((s) => s === "skipped")) return "skipped";
	if (states.every((s) => s === "done" || s === "skipped")) return "done";
	return states.some((s) => s === "done") ? "active" : "pending";
}

function projectPhases(stages: RunView["stages"], guardChecks: GuardCheck[], startedAtMs: number | null): PhaseView[] {
	let cursor = startedAtMs;
	return RUN_PHASES.map(({ phase, stages: covered, checks }) => {
		const state = foldStates(stages.filter((s) => covered.includes(s.stage)).map((s) => s.state));
		const times = guardChecks.filter((c) => checks.includes(c.phase)).map((c) => c.createdAtMs);
		const end = times.length > 0 ? Math.max(...times) : null;
		if (state === "skipped" || state === "pending") return { phase, state, startMs: null, endMs: null };
		const view = { phase, state, startMs: cursor, endMs: state === "active" ? null : end };
		if (end !== null) cursor = end;
		return view;
	});
}

function fallbackOf(guardChecks: GuardCheck[]): FallbackView | null {
	const rows = guardChecks.filter((c) => c.phase === FALLBACK_PHASE);
	const demoted = rows.find((c) => c.name === "kedb_demoted");
	const plan = rows.find((c) => c.name === "slow_path_fallback");
	if (demoted === undefined || plan === undefined) return null;
	const compensation = rows.find((c) => c.name === "compensation");
	const escalation = rows.find((c) => c.name === "escalated_to_human");
	return {
		demoted: demoted.detail,
		compensation: compensation === undefined ? null : { passed: compensation.passed, detail: compensation.detail },
		state: plan.passed && escalation === undefined ? "retrying" : "escalated",
		detail: escalation?.detail ?? plan.detail,
	};
}

function attemptChecks(guardChecks: GuardCheck[], retrying: boolean): GuardCheck[] {
	if (!retrying) return guardChecks.filter((c) => !isFallbackPhase(c.phase));
	return guardChecks.filter((c) => c.phase === "kedb" || (isFallbackPhase(c.phase) && c.phase !== FALLBACK_PHASE)).map((c) => ({ ...c, phase: unprefixedPhase(c.phase) }));
}

export function projectRun(id: string, status: RunStatus, allChecks: GuardCheck[], proposal: ProposalView | null, stabilizationSeconds: number, output: unknown = null, error: string | null = null, startedAtMs: number | null = null): RunView {
	const fallback = fallbackOf(allChecks);
	const retrying = fallback !== null && allChecks.some((c) => c.phase === FALLBACK_PHASE && c.name === "slow_path_fallback" && c.passed);
	const guardChecks = attemptChecks(allChecks, retrying);
	const phase = (name: string) => guardChecks.filter((c) => c.phase === name);
	const kedb = phase("kedb");
	const decide = phase("decide");
	const approval = phase("approval");
	const apply = phase("apply");
	const verify = phase("verify");
	const source = kedb.find((c) => c.name === "source")?.detail;
	const path = retrying ? "llama" : source === "kedb" || source === "llama" ? source : null;
	const applied = apply.find((c) => c.name === "permission");

	const settled: Partial<Record<RunStage, StageState>> = {};
	if (kedb.length > 0 || status === "complete") settled.telemetry = "done";
	if (kedb.length > 0) settled.kedb = "done";
	if (path === "kedb") settled.diagnose = "skipped";
	else if (decide.length > 0) settled.diagnose = "done";
	if (decide.length > 0) settled.decide = "done";
	if (approval.length > 0) settled.approval = approval.every((c) => c.passed) ? "done" : "failed";
	else if (apply.length > 0) settled.approval = "skipped";
	if (applied !== undefined) settled.apply = applied.passed ? "done" : "failed";
	if (verify.length > 0) {
		settled.stabilize = "done";
		settled.verify = verify.find((c) => c.name === "healing_verified")?.passed ? "done" : "failed";
	}

	const live = LIVE.has(status);
	const current = live ? (RUN_STAGES.find((stage) => settled[stage] === undefined) ?? null) : null;
	const stages = RUN_STAGES.map((stage): RunView["stages"][number] => ({ stage, state: settled[stage] ?? (stage === current ? "active" : live ? "pending" : "skipped") }));

	const phases = projectPhases(stages, guardChecks, startedAtMs);
	const stabilizing = current === "stabilize" && applied?.passed === true;
	return {
		id,
		status,
		path,
		fallback,
		decision: decide,
		stages,
		phases,
		startedAtMs,
		// Not status === "waiting": the local engine reports "running" while a run waits for an event.
		awaitingApproval: current === "approval" && decide.some((c) => !c.passed),
		proposal,
		metrics: computeRunMetrics(startedAtMs, phases, guardChecks, proposal),
		actionDiff: null,
		stabilizeEndsAtMs: stabilizing ? applied.createdAtMs + stabilizationSeconds * 1000 : null,
		guardChecks: allChecks,
		output,
		error,
	};
}
