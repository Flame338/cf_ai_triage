import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { decodeApprovalAnswer, decodeRemediationParams, DEFAULT_STABILIZATION_SECONDS, stabilizationWindow, type ApprovalAnswer, type RemediationParams } from "../core/boundaries";
import type { Health } from "../core/chaos";
import { evidenceOf } from "../core/console";
import { compensationKey, effectKey, targetSpecOf, type EffectReceipt, type Observation, type RemediationTarget, type Since } from "../core/effects";
import type { Approval, ApprovalRecord, RecordedDecision } from "./guard";
import type { KedbLookup } from "./kedb";
import { remediationTarget, type SandboxStub } from "./target";
import { AI_STEP, approvalWait, DO_STEP, messageOf, notesFor, toProposalView, unanswered, type AttemptResult, type AttemptSteps, type Proposal, type RemediationResult } from "./attempt";
import { buildDiagnosisPrompt, DIAGNOSE_MAX_TOKENS, diagnose, needsHuman, searchQueryFor, workersAiRunner, type DiagnoseOutcome, type Evidence, type ModelRunner, type Telemetry } from "../core/diagnosis";
import { attemptKey, type FallbackPlan } from "../core/fallback";
import { AI_BUDGET_EXHAUSTED, AI_BUDGET_NAME, estimateNeurons } from "../core/budget";

export { APPROVAL_EVENT, type RemediationResult } from "./attempt";

export type RemediationInput = Partial<RemediationParams>;

const RUNBOOK_HITS = 3;
const POSTMORTEM_HITS = 2;

function firstAttempt(step: WorkflowStep): AttemptSteps {
	return {
		attempt: 1,
		search: (callback) => step.do("luxcore-search", DO_STEP, callback),
		diagnose: (callback) => step.do("llama-diagnose", AI_STEP, callback),
		decide: (callback) => step.do("decide-approval", DO_STEP, callback),
		awaitApproval: async () => (await step.waitForEvent<Partial<ApprovalAnswer>>("await-approval", approvalWait)).payload,
		recordApproval: (callback) => step.do("record-approval", DO_STEP, callback),
		apply: (callback) => step.do("apply-remediation", DO_STEP, callback),
		emit: (callback) => step.do("emit-post-action", DO_STEP, callback),
		stabilize: (seconds) => step.sleep("stabilize", `${seconds} seconds`),
		observe: (callback) => step.do("observe-healing", DO_STEP, callback),
		awaitLateness: (atMs) => step.sleepUntil("await-lateness", atMs),
		observeLate: (callback) => step.do("observe-late", DO_STEP, callback),
		verify: (callback) => step.do("verify-healing", DO_STEP, callback),
	};
}

function fallbackAttempt(step: WorkflowStep): AttemptSteps {
	return {
		attempt: 2,
		search: (callback) => step.do("luxcore-search-fallback", DO_STEP, callback),
		diagnose: (callback) => step.do("llama-diagnose-fallback", AI_STEP, callback),
		decide: (callback) => step.do("decide-approval-fallback", DO_STEP, callback),
		awaitApproval: async () => (await step.waitForEvent<Partial<ApprovalAnswer>>("await-approval-fallback", approvalWait)).payload,
		recordApproval: (callback) => step.do("record-approval-fallback", DO_STEP, callback),
		apply: (callback) => step.do("apply-remediation-fallback", DO_STEP, callback),
		emit: (callback) => step.do("emit-post-action-fallback", DO_STEP, callback),
		stabilize: (seconds) => step.sleep("stabilize-fallback", `${seconds} seconds`),
		observe: (callback) => step.do("observe-healing-fallback", DO_STEP, callback),
		awaitLateness: (atMs) => step.sleepUntil("await-lateness-fallback", atMs),
		observeLate: (callback) => step.do("observe-late-fallback", DO_STEP, callback),
		verify: (callback) => step.do("verify-healing-fallback", DO_STEP, callback),
	};
}

interface RunContext {
	runId: string;
	sandbox: SandboxStub;
	target: RemediationTarget;
	telemetry: Telemetry;
}

/**
 * Each step.do result is stored, so after a crash the instance replays finished steps from storage
 * and resumes at the first unfinished one. Results are kept small and plain JSON for that reason.
 */
export class RemediationWorkflow extends WorkflowEntrypoint<Env, RemediationInput> {
	async run(event: Readonly<WorkflowEvent<RemediationInput>>, step: WorkflowStep): Promise<RemediationResult> {
		const params = decodeRemediationParams(event.payload);
		if (!params.ok) throw new Error(`invalid remediation params: ${params.error}`);
		const runId = event.instanceId;
		const sandbox = this.env.SANDBOXES.getByName(`sandbox:${params.value.sandbox}`);
		const target = remediationTarget(sandbox, params.value.sandbox, targetSpecOf(params.value), this.env.TARGET);

		let telemetry: Telemetry;
		try {
			telemetry = await step.do("collect-telemetry", DO_STEP, async (): Promise<Telemetry> => target.collectTelemetry());
		} catch (error) {
			return this.unreachable(step, sandbox, runId, error);
		}
		if (telemetry.health.status === "HEALTHY") {
			return { status: "no_incident", health: telemetry.health };
		}
		const context: RunContext = { runId, sandbox, target, telemetry };
		const diagnosed = { status: "diagnosed" as const, health: telemetry.health, templates: telemetry.templates };

		const first = firstAttempt(step);
		const lookup = await step.do("kedb-lookup", DO_STEP, async (): Promise<KedbLookup> => sandbox.lookupKnownError(runId, telemetry.templates));
		const proposal: Proposal = lookup.hit ? { source: "kedb", match: lookup } : await this.diagnose(first, sandbox, telemetry);
		const result = await this.attempt(first, context, proposal);
		if (proposal.source !== "kedb" || result.applied?.status !== "applied" || result.verification?.verdict !== "failed") return { ...diagnosed, ...result };

		const failed = { runId, actionId: result.applied.actionId, appliedAtMs: result.applied.appliedAtMs, fence: result.applied.fence };
		const plan = await step.do("plan-fallback", DO_STEP, async (): Promise<FallbackPlan> =>
			(await sandbox.fallback(runId, { kind: "plan", verdict: "failed", knownErrorId: proposal.match.knownErrorId, actionId: failed.actionId })) ?? { kind: "none", compensate: false, reason: "no plan" },
		);
		if (plan.kind !== "fallback") return { ...diagnosed, ...result, fallback: { plan, compensation: null, attempt: null } };

		let compensation: EffectReceipt | null = null;
		if (plan.compensate) {
			compensation = await step
				.do("compensate-kedb-fix", DO_STEP, async (): Promise<EffectReceipt> => target.compensate(failed))
				.catch((error: unknown): EffectReceipt => ({ key: compensationKey(failed), status: "skipped", reason: `the target did not answer: ${messageOf(error)}` }));
			const receipt = compensation;
			await step.do("record-compensation", DO_STEP, async () => {
				await sandbox.fallback(runId, { kind: "compensation", actionId: failed.actionId, receipt });
			});
		}

		const retry = fallbackAttempt(step);
		const attempt = await this.attempt(retry, context, await this.diagnose(retry, sandbox, telemetry));
		if (attempt.decision.verdict === "deny") {
			const reason = `the slow path found no action the policy allows (${attempt.decision.reason}); a human must take over`;
			await step.do("escalate-fallback", DO_STEP, async () => {
				await sandbox.fallback(runId, { kind: "escalation", reason });
			});
		}
		return { ...diagnosed, ...result, fallback: { plan, compensation, attempt } };
	}

	private async attempt(steps: AttemptSteps, { runId, sandbox, target, telemetry }: RunContext, proposal: Proposal): Promise<AttemptResult> {
		const n = steps.attempt;
		const decision = await steps.decide(async () => sandbox.decideApproval(runId, toProposalView(proposal), n));
		const action = decision.verdict === "deny" ? null : decision.actionId;
		if (action === null) return { proposal, decision, approval: { status: "not_needed" }, applied: null, verification: null };

		let approval: Approval = { kind: "policy" };
		let record: ApprovalRecord = { status: "not_needed" };
		if (decision.verdict === "require_approval") {
			record = await this.awaitApproval(steps);
			const answered = record;
			await steps.recordApproval(async () => sandbox.recordApproval(runId, answered, n));
			if (record.status !== "approved") return { proposal, decision, approval: record, applied: null, verification: null };
			approval = { kind: "human", by: record.by };
		}

		const applied = await steps.apply(async () => sandbox.applyRemediation(runId, action, approval, n));
		if (applied.status !== "applied") return { proposal, decision, approval: record, applied, verification: null };

		const { appliedAtMs, fence } = applied;
		const effect = { runId: attemptKey(runId, n), actionId: action, appliedAtMs, fence };
		const receipt = await steps
			.emit(async () => target.perform(effect))
			.catch((error: unknown): EffectReceipt => ({ key: effectKey(effect), status: "skipped", reason: `the target did not answer: ${messageOf(error)}` }));
		const observation: Observation =
			receipt.status === "skipped"
				? { status: "unavailable", reason: `the target did not carry out the fix: ${receipt.reason}` }
				: await this.observe(steps, target, { appliedAtMs, incidentStartedAtMs: telemetry.health.startedAtMs });
		const verification = await steps.verify(async () =>
			sandbox.verifyHealing(
				runId,
				{
					appliedAtMs,
					actionId: action,
					templates: telemetry.templates,
					knownErrorId: proposal.source === "kedb" ? proposal.match.knownErrorId : null,
					notes: notesFor(proposal),
					observation,
				},
				n,
			),
		);
		return { proposal, decision, approval: record, applied, verification };
	}

	private async observe(steps: AttemptSteps, target: RemediationTarget, since: Since): Promise<Observation> {
		await steps.stabilize(this.stabilizationSeconds());
		const first = await steps.observe(async () => target.observe(since)).catch(unanswered);
		if (first.status !== "not_yet") return first;
		await steps.awaitLateness(first.readyAtMs);
		return steps.observeLate(async () => target.observe(since)).catch(unanswered);
	}

	/** Collecting telemetry failed after its retries: record why and leave the incident to a human, so the rest of the demo keeps working. */
	private async unreachable(step: WorkflowStep, sandbox: SandboxStub, runId: string, error: unknown): Promise<RemediationResult> {
		const proposal: Proposal = { source: "llama", query: "", evidence: [], outcome: needsHuman("the target did not answer", 0, [messageOf(error)]) };
		const health = await step.do("read-health", DO_STEP, async (): Promise<Health> => (await sandbox.state()).health);
		const decision = await step.do("decide-unreachable", DO_STEP, async (): Promise<RecordedDecision> => sandbox.decideApproval(runId, toProposalView(proposal)));
		return { status: "diagnosed", health, templates: [], proposal, decision, approval: { status: "not_needed" }, applied: null, verification: null };
	}

	private async diagnose(steps: AttemptSteps, sandbox: SandboxStub, telemetry: Telemetry): Promise<Proposal> {
		const query = searchQueryFor(telemetry);
		const evidence = await steps.search(async (): Promise<Evidence[]> => {
			if (query === "") return [];
			const [runbooks, postmortems] = await Promise.all([sandbox.search(query, RUNBOOK_HITS, "runbook"), sandbox.search(query, POSTMORTEM_HITS, "postmortem")]);
			return [...runbooks, ...postmortems].map(evidenceOf);
		});

		let outcome: DiagnoseOutcome;
		try {
			outcome = await steps.diagnose(async () => diagnose(this.budgetedRunner(), buildDiagnosisPrompt(telemetry, evidence)));
		} catch (error) {
			outcome = needsHuman("Workers AI did not answer", 0, [error instanceof Error ? error.message : String(error)]);
		}
		return { source: "llama", query, evidence: evidence.map((e) => e.id), outcome };
	}

	private stabilizationSeconds(): number {
		const window = stabilizationWindow(this.env.VERIFY_STABILIZATION_SECONDS);
		if (window.invalid !== null) console.error(JSON.stringify({ event: "invalid_stabilization_window", error: window.invalid, fallback: DEFAULT_STABILIZATION_SECONDS }));
		return window.seconds;
	}

	private async awaitApproval(steps: AttemptSteps): Promise<ApprovalRecord> {
		let payload: unknown;
		try {
			payload = await steps.awaitApproval();
		} catch {
			return { status: "timed_out" };
		}
		const answer = decodeApprovalAnswer(payload);
		if (!answer.ok) return { status: "invalid", error: answer.error };
		return answer.value.approved ? { status: "approved", by: answer.value.by } : { status: "rejected", by: answer.value.by };
	}

	private budgetedRunner(): ModelRunner {
		const run = workersAiRunner(this.env.AI);
		return async (messages) => {
			if (!(await this.env.AI_BUDGET.getByName(AI_BUDGET_NAME).take(estimateNeurons(messages, DIAGNOSE_MAX_TOKENS))).ok) throw new Error(AI_BUDGET_EXHAUSTED);
			return run(messages);
		};
	}
}
