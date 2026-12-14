import { decodeApprovalAnswer, type SessionId, decodeStabilizationSeconds, DEFAULT_STABILIZATION_SECONDS, type ApprovalAnswer } from "../core/boundaries";
import { waitingRunOf, type WaitingRun } from "../core/command";
import { projectRun, type RunView } from "../core/console";
import { APPROVAL_EVENT } from "../remediation/workflow";

export function triage(env: Env, sid: SessionId) {
	return env.SANDBOXES.getByName(`sandbox:${sid}`);
}

export type SendResult = { ok: true; answer: ApprovalAnswer } | { ok: false; status: 400 | 404; error: string };

async function ownedInstance(env: Env, sid: SessionId, id: string) {
	const startedAtMs = await triage(env, sid).runStartedAt(id);
	if (startedAtMs === null) return null;
	const instance = await env.REMEDIATION_WORKFLOW.get(id).catch(() => null);
	return instance === null ? null : { instance, startedAtMs };
}

/** The one way an approval answer reaches a run. The workflow still re-checks live health before it applies anything. */
export async function sendApproval(env: Env, sid: SessionId, id: string, payload: unknown): Promise<SendResult> {
	const owned = await ownedInstance(env, sid, id);
	if (owned === null) return { ok: false, status: 404, error: `unknown remediation: ${id}` };
	const answer = decodeApprovalAnswer(payload);
	if (!answer.ok) return { ok: false, status: 400, error: answer.error };
	await owned.instance.sendEvent({ type: APPROVAL_EVENT, payload: answer.value });
	return { ok: true, answer: answer.value };
}

export async function viewRun(env: Env, sid: SessionId, id: string): Promise<RunView | null> {
	const owned = await ownedInstance(env, sid, id);
	if (owned === null) return null;
	const stub = triage(env, sid);
	const [{ status, output, error }, guardChecks, proposal] = await Promise.all([owned.instance.status(), stub.guardChecks(id), stub.runProposal(id)]);
	const stabilization = decodeStabilizationSeconds(env.VERIFY_STABILIZATION_SECONDS);
	return projectRun(id, status, guardChecks, proposal, stabilization.ok ? stabilization.value : DEFAULT_STABILIZATION_SECONDS, output ?? null, error?.message ?? null, owned.startedAtMs);
}

/** The recent runs paused for a human, which a chat command may answer. */
export async function waitingRuns(env: Env, sid: SessionId): Promise<WaitingRun[]> {
	const { runIds } = await triage(env, sid).state();
	const runs = await Promise.all(runIds.map((id) => viewRun(env, sid, id)));
	return runs.flatMap((run) => {
		const waiting = run === null ? null : waitingRunOf(run);
		return waiting === null ? [] : [waiting];
	});
}
