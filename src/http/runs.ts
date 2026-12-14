import { decodeApprovalAnswer, decodeStabilizationSeconds, DEFAULT_STABILIZATION_SECONDS, type ApprovalAnswer } from "../core/boundaries";
import { waitingRunOf, type WaitingRun } from "../core/command";
import { projectRun, type RunView } from "../core/console";
import { APPROVAL_EVENT } from "../remediation/workflow";

/** The visitor's own sandbox; `sid` comes only from a signed cookie (src/http/session.ts). */
export function triage(env: Env, sid: string) {
	return env.MY_DURABLE_OBJECT.getByName(`sandbox:${sid}`);
}

export type SendResult = { ok: true; answer: ApprovalAnswer } | { ok: false; status: 400 | 404; error: string };

/**
 * The Workflows binding knows every run of every sandbox, so a run is only looked up once the visitor's
 * sandbox says it started it. Any other id is "unknown", the same answer as an id that never existed.
 */
async function ownedInstance(env: Env, sid: string, id: string) {
	if (!(await triage(env, sid).ownsRun(id))) return null;
	return env.REMEDIATION_WORKFLOW.get(id).catch(() => null);
}

/** The one way an approval answer reaches a run. The workflow still re-checks live health before it applies anything. */
export async function sendApproval(env: Env, sid: string, id: string, payload: unknown): Promise<SendResult> {
	const instance = await ownedInstance(env, sid, id);
	if (instance === null) return { ok: false, status: 404, error: `unknown remediation: ${id}` };
	const answer = decodeApprovalAnswer(payload);
	if (!answer.ok) return { ok: false, status: 400, error: answer.error };
	await instance.sendEvent({ type: APPROVAL_EVENT, payload: answer.value });
	return { ok: true, answer: answer.value };
}

/** A run's stages for the console, or null when this sandbox did not start it or the Workflows binding no longer knows it. */
export async function viewRun(env: Env, sid: string, id: string): Promise<RunView | null> {
	const instance = await ownedInstance(env, sid, id);
	if (instance === null) return null;
	const stub = triage(env, sid);
	const [{ status, output, error }, guardChecks, proposal] = await Promise.all([instance.status(), stub.guardChecks(id), stub.runProposal(id)]);
	const stabilization = decodeStabilizationSeconds(env.VERIFY_STABILIZATION_SECONDS);
	return projectRun(id, status, guardChecks, proposal, stabilization.ok ? stabilization.value : DEFAULT_STABILIZATION_SECONDS, output ?? null, error?.message ?? null);
}

/** The recent runs paused for a human, which a chat command may answer. */
export async function waitingRuns(env: Env, sid: string): Promise<WaitingRun[]> {
	const { runIds } = await triage(env, sid).state();
	const runs = await Promise.all(runIds.map((id) => viewRun(env, sid, id)));
	return runs.flatMap((run) => {
		const waiting = run === null ? null : waitingRunOf(run);
		return waiting === null ? [] : [waiting];
	});
}
