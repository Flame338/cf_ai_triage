import type { WorkflowStepConfig } from "cloudflare:workers";
import type { Health } from "../core/chaos";
import type { ProposalView } from "../core/console";
import type { DiagnoseOutcome, Evidence } from "../core/diagnosis";
import type { EffectReceipt, Observation } from "../core/effects";
import type { Attempt, FallbackPlan } from "../core/fallback";
import type { DiagnosisNotes } from "../core/learn";
import type { ApplyResult, ApprovalRecord, RecordedDecision } from "./guard";
import type { KedbLookup, Verification } from "./kedb";

export const APPROVAL_EVENT = "approval";
const APPROVAL_TIMEOUT = "30 minutes";

export const DO_STEP: WorkflowStepConfig = { retries: { limit: 3, delay: "1 second", backoff: "exponential" }, timeout: "30 seconds" };
export const AI_STEP: WorkflowStepConfig = { retries: { limit: 2, delay: "5 seconds", backoff: "exponential" }, timeout: "2 minutes" };

type Run<T> = (callback: () => Promise<T>) => Promise<T>;

export interface AttemptSteps {
	attempt: Attempt;
	search: Run<Evidence[]>;
	diagnose: Run<DiagnoseOutcome>;
	decide: Run<RecordedDecision>;
	awaitApproval: () => Promise<unknown>;
	recordApproval: Run<void>;
	apply: Run<ApplyResult>;
	emit: Run<EffectReceipt>;
	stabilize: (seconds: number) => Promise<void>;
	observe: Run<Observation>;
	awaitLateness: (atMs: number) => Promise<void>;
	observeLate: Run<Observation>;
	verify: Run<Verification>;
}

export const approvalWait = { type: APPROVAL_EVENT, timeout: APPROVAL_TIMEOUT } as const;

export type Proposal =
	| { source: "kedb"; match: Extract<KedbLookup, { hit: true }> }
	| { source: "llama"; query: string; evidence: string[]; outcome: DiagnoseOutcome };

export interface AttemptResult {
	proposal: Proposal;
	decision: RecordedDecision;
	approval: ApprovalRecord;
	applied: ApplyResult | null;
	verification: Verification | null;
}

export interface FallbackResult {
	plan: FallbackPlan;
	compensation: EffectReceipt | null;
	attempt: AttemptResult | null;
}

export type RemediationResult =
	| { status: "no_incident"; health: Health }
	| ({
			status: "diagnosed";
			health: Health;
			templates: string[];
			fallback?: FallbackResult;
	  } & AttemptResult);

export function toProposalView(proposal: Proposal): ProposalView {
	if (proposal.source === "kedb") {
		const { knownErrorId, actionId, overlap } = proposal.match;
		return { source: "kedb", knownErrorId, actionId, overlap: { jaccard: overlap.jaccard, containment: overlap.containment } };
	}
	const { query, evidence, outcome } = proposal;
	const neurons = outcome.neurons;
	if (outcome.status === "needs_human") {
		return { source: "llama", query, evidence, neurons, outcome: { status: "needs_human", reason: outcome.reason, errors: outcome.errors, attempts: outcome.attempts } };
	}
	const { actionId, summary, rootCause, rationale, confidence } = outcome.diagnosis;
	return { source: "llama", query, evidence, neurons, outcome: { status: "proposed", actionId, summary, rootCause, rationale, confidence, attempts: outcome.attempts } };
}

export function notesFor(proposal: Proposal): DiagnosisNotes {
	if (proposal.source === "kedb") {
		const { knownErrorId, overlap } = proposal.match;
		return {
			summary: `The incident's log templates matched known error ${knownErrorId}.`,
			rootCause: `The same as ${knownErrorId}, whose fix was verified before (jaccard ${overlap.jaccard.toFixed(2)}, containment ${overlap.containment.toFixed(2)}).`,
		};
	}
	return proposal.outcome.status === "proposed" ? { summary: proposal.outcome.diagnosis.summary, rootCause: proposal.outcome.diagnosis.rootCause } : { summary: "", rootCause: "" };
}

export function messageOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

export function unanswered(error: unknown): Observation {
	return { status: "unavailable", reason: `the target did not answer: ${messageOf(error)}` };
}
