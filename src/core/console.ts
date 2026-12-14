import type { ActionId } from "./actions";
import type { Health, LogLine } from "./chaos";
import type { ChatEntry } from "./chat";
import type { Evidence } from "./diagnosis";
import type { FailureType, Kind } from "./seed";

export interface SearchHit {
	rank: number;
	id: string;
	kind: Kind;
	failure_type: FailureType | null;
	title: string;
	score: number;
	snippet: string;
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
	runIds: string[];
	chat: ChatEntry[];
}

export type ConsoleEvent =
	| { type: "snapshot"; state: ConsoleState }
	| { type: "health"; health: Health; docCount: number; byKind: Record<Kind, number> }
	| { type: "logs"; replace: boolean; lines: LogLine[] }
	| { type: "killSwitch"; enabled: boolean }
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

export type ProposalView =
	| { source: "kedb"; knownErrorId: string; actionId: ActionId; overlap: { jaccard: number; containment: number } }
	| {
			source: "llama";
			query: string;
			evidence: string[];
			outcome:
				| { status: "proposed"; actionId: ActionId; summary: string; rootCause: string; rationale: string; confidence: number; attempts: number }
				| { status: "needs_human"; reason: string; errors: string[]; attempts: number };
	  };

export function proposedActionOf(proposal: ProposalView): ActionId | null {
	if (proposal.source === "kedb") return proposal.actionId;
	return proposal.outcome.status === "proposed" ? proposal.outcome.actionId : null;
}

export interface RunView {
	id: string;
	status: RunStatus;
	path: "kedb" | "llama" | null;
	stages: { stage: RunStage; state: StageState }[];
	awaitingApproval: boolean;
	proposal: ProposalView | null;
	stabilizeEndsAtMs: number | null;
	guardChecks: GuardCheck[];
	output: unknown;
	error: string | null;
}

const LIVE: ReadonlySet<RunStatus> = new Set(["queued", "running", "waiting", "paused", "waitingForPause", "rollingBack"]);

export function projectRun(id: string, status: RunStatus, guardChecks: GuardCheck[], proposal: ProposalView | null, stabilizationSeconds: number, output: unknown = null, error: string | null = null): RunView {
	const phase = (name: string) => guardChecks.filter((c) => c.phase === name);
	const kedb = phase("kedb");
	const decide = phase("decide");
	const approval = phase("approval");
	const apply = phase("apply");
	const verify = phase("verify");
	const source = kedb.find((c) => c.name === "source")?.detail;
	const path = source === "kedb" || source === "llama" ? source : null;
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

	const stabilizing = current === "stabilize" && applied?.passed === true;
	return {
		id,
		status,
		path,
		stages,
		// Not status === "waiting": the local engine reports "running" while a run waits for an event.
		awaitingApproval: current === "approval" && decide.some((c) => !c.passed),
		proposal,
		stabilizeEndsAtMs: stabilizing ? applied.createdAtMs + stabilizationSeconds * 1000 : null,
		guardChecks,
		output,
		error,
	};
}
