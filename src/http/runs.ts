import { decodeApprovalAnswer, decodeStabilizationSeconds, DEFAULT_STABILIZATION_SECONDS, type ApprovalAnswer } from "../core/boundaries";
import { waitingRunOf, type WaitingRun } from "../core/command";
import { projectRun, type RunView } from "../core/console";
import { APPROVAL_EVENT } from "../remediation/workflow";

export function triage(env: Env) {
	return env.MY_DURABLE_OBJECT.getByName("triage");
}

export type SendResult = { ok: true; answer: ApprovalAnswer } | { ok: false; status: 400 | 404; error: string };

/** The one way an approval answer reaches a run. The workflow still re-checks live health before it applies anything. */
export async function sendApproval(env: Env, id: string, payload: unknown): Promise<SendResult> {
	const instance = await env.REMEDIATION_WORKFLOW.get(id).catch(() => null);
	if (instance === null) return { ok: false, status: 404, error: `unknown remediation: ${id}` };
	const answer = decodeApprovalAnswer(payload);
	if (!answer.ok) return { ok: false, status: 400, error: answer.error };
	await instance.sendEvent({ type: APPROVAL_EVENT, payload: answer.value });
	return { ok: true, answer: answer.value };
}

/** A run's stages for the console, or null when the Workflows binding no longer knows the instance. */
export async function viewRun(env: Env, id: string): Promise<RunView | null> {
	const instance = await env.REMEDIATION_WORKFLOW.get(id).catch(() => null);
	if (instance === null) return null;
	const stub = triage(env);
	const [{ status, output, error }, guardChecks, proposal] = await Promise.all([instance.status(), stub.guardChecks(id), stub.runProposal(id)]);
	const stabilization = decodeStabilizationSeconds(env.VERIFY_STABILIZATION_SECONDS);
	return projectRun(id, status, guardChecks, proposal, stabilization.ok ? stabilization.value : DEFAULT_STABILIZATION_SECONDS, output ?? null, error?.message ?? null);
}

/** The recent runs paused for a human, which a chat command may answer. */
export async function waitingRuns(env: Env): Promise<WaitingRun[]> {
	const { runIds } = await triage(env).state();
	const runs = await Promise.all(runIds.map((id) => viewRun(env, id)));
	return runs.flatMap((run) => {
		const waiting = run === null ? null : waitingRunOf(run);
		return waiting === null ? [] : [waiting];
	});
}
