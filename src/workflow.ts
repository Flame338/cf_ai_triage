import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep, type WorkflowStepConfig } from "cloudflare:workers";
import type { Health } from "./chaos";
import { buildDiagnosisPrompt, diagnose, needsHuman, searchQueryFor, workersAiRunner, type DiagnoseOutcome, type Evidence, type Telemetry } from "./remediation";

export type RemediationParams = Record<string, never>;

export type RemediationResult =
	| { status: "no_incident"; health: Health }
	| { status: "diagnosed"; health: Health; query: string; evidence: string[]; outcome: DiagnoseOutcome };

const RUNBOOK_HITS = 3;
const POSTMORTEM_HITS = 2;

const DO_STEP: WorkflowStepConfig = { retries: { limit: 3, delay: "1 second", backoff: "exponential" }, timeout: "30 seconds" };
const AI_STEP: WorkflowStepConfig = { retries: { limit: 2, delay: "5 seconds", backoff: "exponential" }, timeout: "2 minutes" };

/**
 * Steps 1 to 3 of a remediation: collect telemetry, search runbooks and postmortems, diagnose.
 * Each step.do result is stored, so after a crash the instance replays finished steps from storage
 * and resumes at the first unfinished one. Results are kept small and plain JSON for that reason.
 */
export class RemediationWorkflow extends WorkflowEntrypoint<Env, RemediationParams> {
	async run(_event: Readonly<WorkflowEvent<RemediationParams>>, step: WorkflowStep): Promise<RemediationResult> {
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

		return { status: "diagnosed", health: telemetry.health, query, evidence: evidence.map((e) => e.id), outcome };
	}

	private triage() {
		return this.env.MY_DURABLE_OBJECT.getByName("triage");
	}
}
