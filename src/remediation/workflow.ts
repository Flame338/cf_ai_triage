import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep, type WorkflowStepConfig } from "cloudflare:workers";
import { decodeApprovalAnswer, decodeRemediationParams, decodeStabilizationSeconds, DEFAULT_STABILIZATION_SECONDS, type ApprovalAnswer, type RemediationParams } from "../core/boundaries";
import type { Health } from "../core/chaos";
import type { ProposalView } from "../core/console";
import type { Approval, ApplyResult, ApprovalRecord, RecordedDecision } from "./guard";
import type { KedbLookup, Verification } from "./kedb";
import type { DiagnosisNotes } from "../core/learn";
import { buildDiagnosisPrompt, diagnose, needsHuman, searchQueryFor, workersAiRunner, type DiagnoseOutcome, type Evidence, type ModelRunner, type Telemetry } from "../core/diagnosis";
import { AI_BUDGET_EXHAUSTED, AI_BUDGET_NAME } from "../core/budget";

/** Workflow input; a missing scenario means the fix heals. Decoded again in run(), since a direct create can pass anything. */
export type RemediationInput = Partial<RemediationParams>;

/** Where the proposed action came from: a known error on the fast path, or search and diagnosis on the slow path. */
export type Proposal =
	| { source: "kedb"; match: Extract<KedbLookup, { hit: true }> }
	| { source: "llama"; query: string; evidence: string[]; outcome: DiagnoseOutcome };

export type RemediationResult =
	| { status: "no_incident"; health: Health }
	| {
			status: "diagnosed";
			health: Health;
			/** The incident's fingerprint, looked up in the KEDB. */
			templates: string[];
			proposal: Proposal;
			decision: RecordedDecision;
			approval: ApprovalRecord;
			/** Null when nothing was attempted: denied, rejected or timed out. */
			applied: ApplyResult | null;
			/** Null unless the action was applied. */
			verification: Verification | null;
	  };

/** The event a human sends to answer a require_approval decision; see POST /api/remediations/:id/approval. */
export const APPROVAL_EVENT = "approval";
/** No answer by then means no action. */
const APPROVAL_TIMEOUT = "30 minutes";

const RUNBOOK_HITS = 3;
const POSTMORTEM_HITS = 2;

const DO_STEP: WorkflowStepConfig = { retries: { limit: 3, delay: "1 second", backoff: "exponential" }, timeout: "30 seconds" };
const AI_STEP: WorkflowStepConfig = { retries: { limit: 2, delay: "5 seconds", backoff: "exponential" }, timeout: "2 minutes" };

/**
 * A remediation as a MAPE-K loop over the Known Error Database (KEDB):
 * collect telemetry, look the incident's log templates up in the KEDB, and on a match take the
 * known fix (fast path); otherwise search runbooks and postmortems and ask the model (slow path).
 * Both paths then pass the same gates: decide, approve, apply. After a fix, the run waits for the
 * system to settle and verifies it from the lines logged since; only a verified fix is kept in the KEDB.
 *
 * Each step.do result is stored, so after a crash the instance replays finished steps from storage
 * and resumes at the first unfinished one. Results are kept small and plain JSON for that reason.
 */
export class RemediationWorkflow extends WorkflowEntrypoint<Env, RemediationInput> {
	async run(event: Readonly<WorkflowEvent<RemediationInput>>, step: WorkflowStep): Promise<RemediationResult> {
		const params = decodeRemediationParams(event.payload);
		if (!params.ok) throw new Error(`invalid remediation params: ${params.error}`);
		const runId = event.instanceId;
		this.sandbox = params.value.sandbox;

		const telemetry = await step.do("collect-telemetry", DO_STEP, async (): Promise<Telemetry> => this.triage().collectTelemetry());
		if (telemetry.health.status === "HEALTHY") {
			return { status: "no_incident", health: telemetry.health };
		}

		const lookup = await step.do("kedb-lookup", DO_STEP, async (): Promise<KedbLookup> => this.triage().lookupKnownError(runId, telemetry.templates));
		const proposal: Proposal = lookup.hit ? { source: "kedb", match: lookup } : await this.diagnose(step, telemetry);

		const decision = await step.do("decide-approval", DO_STEP, async (): Promise<RecordedDecision> => this.triage().decideApproval(runId, toProposalView(proposal)));
		const diagnosed = { status: "diagnosed" as const, health: telemetry.health, templates: telemetry.templates, proposal, decision };

		const action = decision.verdict === "deny" ? null : decision.actionId;
		if (action === null) {
			return { ...diagnosed, approval: { status: "not_needed" }, applied: null, verification: null };
		}

		let approval: Approval = { kind: "policy" };
		let record: ApprovalRecord = { status: "not_needed" };
		if (decision.verdict === "require_approval") {
			record = await this.awaitApproval(step);
			await step.do("record-approval", DO_STEP, async () => this.triage().recordApproval(runId, record));
			if (record.status !== "approved") {
				return { ...diagnosed, approval: record, applied: null, verification: null };
			}
			approval = { kind: "human", by: record.by };
		}

		const applied = await step.do("apply-remediation", DO_STEP, async (): Promise<ApplyResult> => this.triage().applyRemediation(runId, action, approval));
		if (applied.status !== "applied") {
			return { ...diagnosed, approval: record, applied, verification: null };
		}

		const { appliedAtMs } = applied;
		await step.do("emit-post-action", DO_STEP, async (): Promise<number> => this.triage().emitPostAction(runId, appliedAtMs, params.value.scenario));
		await step.sleep("stabilize", `${this.stabilizationSeconds()} seconds`);
		const verification = await step.do("verify-healing", DO_STEP, async (): Promise<Verification> =>
			this.triage().verifyHealing(runId, {
				appliedAtMs,
				actionId: action,
				templates: telemetry.templates,
				knownErrorId: proposal.source === "kedb" ? proposal.match.knownErrorId : null,
				notes: notesFor(proposal),
			}),
		);
		return { ...diagnosed, approval: record, applied, verification };
	}

	/** The slow path: search runbooks and postmortems, then ask the model. */
	private async diagnose(step: WorkflowStep, telemetry: Telemetry): Promise<Proposal> {
		const query = searchQueryFor(telemetry);
		const evidence = await step.do("luxcore-search", DO_STEP, async (): Promise<Evidence[]> => {
			if (query === "") return [];
			const stub = this.triage();
			const [runbooks, postmortems] = await Promise.all([stub.search(query, RUNBOOK_HITS, "runbook"), stub.search(query, POSTMORTEM_HITS, "postmortem")]);
			return [...runbooks, ...postmortems].map((hit) => ({ id: hit.id, kind: hit.kind, failureType: hit.failure_type, title: hit.title, snippet: hit.snippet }));
		});

		let outcome: DiagnoseOutcome;
		try {
			outcome = await step.do("llama-diagnose", AI_STEP, async () => diagnose(this.budgetedRunner(), buildDiagnosisPrompt(telemetry, evidence)));
		} catch (error) {
			// Retries are spent (Workers AI down or over quota); fall back rather than fail the instance.
			outcome = needsHuman("Workers AI did not answer", 0, [error instanceof Error ? error.message : String(error)]);
		}
		return { source: "llama", query, evidence: evidence.map((e) => e.id), outcome };
	}

	/** How long the system gets to settle after a fix before it is judged; VERIFY_STABILIZATION_SECONDS in wrangler.jsonc. */
	private stabilizationSeconds(): number {
		const parsed = decodeStabilizationSeconds(this.env.VERIFY_STABILIZATION_SECONDS);
		if (parsed.ok) return parsed.value;
		console.error(JSON.stringify({ event: "invalid_stabilization_window", error: parsed.error, fallback: DEFAULT_STABILIZATION_SECONDS }));
		return DEFAULT_STABILIZATION_SECONDS;
	}

	/** Waits for a human answer. A timeout, or an answer that does not parse, means no action. */
	private async awaitApproval(step: WorkflowStep): Promise<ApprovalRecord> {
		// The payload's declared type is only a hint; whoever sent the event may not have used the HTTP route.
		let payload: unknown;
		try {
			payload = (await step.waitForEvent<Partial<ApprovalAnswer>>("await-approval", { type: APPROVAL_EVENT, timeout: APPROVAL_TIMEOUT })).payload;
		} catch {
			return { status: "timed_out" };
		}
		const answer = decodeApprovalAnswer(payload);
		if (!answer.ok) return { status: "invalid", error: answer.error };
		return answer.value.approved ? { status: "approved", by: answer.value.by } : { status: "rejected", by: answer.value.by };
	}

	/** The sandbox that started this run, from its params; every read and write goes back to it. */
	private sandbox = "";

	private triage() {
		return this.env.MY_DURABLE_OBJECT.getByName(`sandbox:${this.sandbox}`);
	}

	/** Workers AI, charged to the global daily budget before every call, including diagnose's own retry. */
	private budgetedRunner(): ModelRunner {
		const run = workersAiRunner(this.env.AI);
		return async (messages) => {
			if (!(await this.env.AI_BUDGET.getByName(AI_BUDGET_NAME).take()).ok) throw new Error(AI_BUDGET_EXHAUSTED);
			return run(messages);
		};
	}
}

/** What the console shows of a proposal. The Durable Object derives the action and outcome from it, so the stored view and the decision cannot disagree. */
function toProposalView(proposal: Proposal): ProposalView {
	if (proposal.source === "kedb") {
		const { knownErrorId, actionId, overlap } = proposal.match;
		return { source: "kedb", knownErrorId, actionId, overlap: { jaccard: overlap.jaccard, containment: overlap.containment } };
	}
	const { query, evidence, outcome } = proposal;
	if (outcome.status === "needs_human") {
		return { source: "llama", query, evidence, outcome: { status: "needs_human", reason: outcome.reason, errors: outcome.errors, attempts: outcome.attempts } };
	}
	const { actionId, summary, rootCause, rationale, confidence } = outcome.diagnosis;
	return { source: "llama", query, evidence, outcome: { status: "proposed", actionId, summary, rootCause, rationale, confidence, attempts: outcome.attempts } };
}

/** What the postmortem says about the incident: the model's diagnosis, or the known error that matched. */
function notesFor(proposal: Proposal): DiagnosisNotes {
	if (proposal.source === "kedb") {
		const { knownErrorId, overlap } = proposal.match;
		return {
			summary: `The incident's log templates matched known error ${knownErrorId}.`,
			rootCause: `The same as ${knownErrorId}, whose fix was verified before (jaccard ${overlap.jaccard.toFixed(2)}, containment ${overlap.containment.toFixed(2)}).`,
		};
	}
	return proposal.outcome.status === "proposed" ? { summary: proposal.outcome.diagnosis.summary, rootCause: proposal.outcome.diagnosis.rootCause } : { summary: "", rootCause: "" };
}
