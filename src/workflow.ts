import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep, type WorkflowStepConfig } from "cloudflare:workers";
import { decodeApprovalAnswer, type ApprovalAnswer } from "./boundaries";
import type { Health } from "./chaos";
import type { Approval, ApprovalRecord, RecordedDecision } from "./guard";
import type { HealResult } from "./heal";
import { buildDiagnosisPrompt, diagnose, needsHuman, searchQueryFor, workersAiRunner, type DiagnoseOutcome, type Evidence, type Telemetry } from "./remediation";

export type RemediationParams = Record<string, never>;

export type RemediationResult =
	| { status: "no_incident"; health: Health }
	| {
			status: "diagnosed";
			health: Health;
			query: string;
			evidence: string[];
			outcome: DiagnoseOutcome;
			decision: RecordedDecision;
			approval: ApprovalRecord;
			resolution: Resolution;
	  };

/** "no change made" when the run ends before heal-and-learn: denied, rejected, timed out or unreadable. */
export type Resolution = HealResult | { status: "no_change"; message: "no change made"; reason: string };

/** The event a human sends to answer a require_approval decision; see POST /api/remediations/:id/approval. */
export const APPROVAL_EVENT = "approval";
/** No answer by then means no action. */
export const APPROVAL_TIMEOUT = "30 minutes";

const RUNBOOK_HITS = 3;
const POSTMORTEM_HITS = 2;

const DO_STEP: WorkflowStepConfig = { retries: { limit: 3, delay: "1 second", backoff: "exponential" }, timeout: "30 seconds" };
const AI_STEP: WorkflowStepConfig = { retries: { limit: 2, delay: "5 seconds", backoff: "exponential" }, timeout: "2 minutes" };

/**
 * A remediation: collect telemetry, search runbooks and postmortems, diagnose, decide, approve, heal and learn.
 * Each step.do result is stored, so after a crash the instance replays finished steps from storage
 * and resumes at the first unfinished one. Results are kept small and plain JSON for that reason.
 *
 * The approval policy (src/policy.ts) gates heal-and-learn: deny ends the run, require_approval
 * waits for a human, auto goes straight on. Every way out before heal-and-learn ends with "no
 * change made". heal-and-learn checks the policy again against live health, then heals and
 * learns at most once per run (src/heal.ts).
 */
export class RemediationWorkflow extends WorkflowEntrypoint<Env, RemediationParams> {
	async run(event: Readonly<WorkflowEvent<RemediationParams>>, step: WorkflowStep): Promise<RemediationResult> {
		const telemetry = await step.do("collect-telemetry", DO_STEP, async (): Promise<Telemetry> => this.triage().collectTelemetry());
		if (telemetry.health.status === "HEALTHY") {
			return { status: "no_incident", health: telemetry.health };
		}

		const query = searchQueryFor(telemetry);
		const evidence = await step.do("luxcore-search", DO_STEP, async (): Promise<Evidence[]> => {
			if (query === "") return [];
			const stub = this.triage();
			const [runbooks, postmortems] = await Promise.all([stub.search(query, RUNBOOK_HITS, "runbook"), stub.search(query, POSTMORTEM_HITS, "postmortem")]);
			return [...runbooks, ...postmortems].map((hit) => ({ id: hit.id, kind: hit.kind, failureType: hit.failure_type, title: hit.title, snippet: hit.snippet }));
		});

		let outcome: DiagnoseOutcome;
		try {
			outcome = await step.do("llama-diagnose", AI_STEP, async () => diagnose(workersAiRunner(this.env.AI), buildDiagnosisPrompt(telemetry, evidence)));
		} catch (error) {
			// Retries are spent (Workers AI down or over quota); fall back rather than fail the instance.
			outcome = needsHuman("Workers AI did not answer", 0, [error instanceof Error ? error.message : String(error)]);
		}

		const runId = event.instanceId;
		const proposed = outcome.status === "proposed" ? outcome.diagnosis.actionId : null;
		const decision = await step.do("decide-approval", DO_STEP, async (): Promise<RecordedDecision> => this.triage().decideApproval(runId, proposed, outcome.status));
		const diagnosed = { status: "diagnosed" as const, health: telemetry.health, query, evidence: evidence.map((e) => e.id), outcome, decision };

		const action = decision.verdict === "deny" ? null : decision.actionId;
		if (action === null) {
			return { ...diagnosed, approval: { status: "not_needed" }, resolution: noChange(`denied: ${decision.reason}`) };
		}

		let approval: Approval = { kind: "policy" };
		let record: ApprovalRecord = { status: "not_needed" };
		if (decision.verdict === "require_approval") {
			record = await this.awaitApproval(step);
			await step.do("record-approval", DO_STEP, async () => this.triage().recordApproval(runId, record));
			if (record.status !== "approved") {
				return { ...diagnosed, approval: record, resolution: noChange(`approval ${record.status}`) };
			}
			approval = { kind: "human", by: record.by };
		}

		const notes = outcome.status === "proposed" ? { summary: outcome.diagnosis.summary, rootCause: outcome.diagnosis.rootCause } : { summary: "", rootCause: "" };
		const resolution = await step.do("heal-and-learn", DO_STEP, async (): Promise<HealResult> => this.triage().healAndLearn(runId, action, approval, notes));
		return { ...diagnosed, approval: record, resolution };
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

	private triage() {
		return this.env.MY_DURABLE_OBJECT.getByName("triage");
	}
}

function noChange(reason: string): Resolution {
	return { status: "no_change", message: "no change made", reason };
}
