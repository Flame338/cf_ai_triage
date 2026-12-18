import { buildActionDiff } from "../core/action-diff";
import { decodeApprovalAnswer, stabilizationWindow, type ApprovalAnswer, type RemediationParams, type RemediationRequest, type SessionId } from "../core/boundaries";
import { targetFor } from "../core/effects";
import { waitingRunOf, type WaitingRun } from "../core/command";
import { projectRun, proposedActionOf, type RunView } from "../core/console";
import { APPROVAL_EVENT } from "../remediation/workflow";

export function triage(env: Env, sid: SessionId) {
	return env.SANDBOXES.getByName(`sandbox:${sid}`);
}

const WORKFLOW_UNAVAILABLE = "remediation runs need a deployed Workflow, and this deployment has none; Worker previews cannot create one, so run them on production or under npm run dev";

export type StartResult =
	| { ok: true; id: string; params: RemediationRequest; target: RemediationParams["target"]; status: Awaited<ReturnType<Awaited<ReturnType<Env["REMEDIATION_WORKFLOW"]["create"]>>["status"]>> }
	| { ok: false; status: 503; error: string };

export async function startRun(env: Env, sid: SessionId, request: RemediationRequest): Promise<StartResult> {
	const stub = triage(env, sid);
	const { health } = await stub.state();
	const params = { ...request, sandbox: sid, target: targetFor(health.failureType) };
	let instance: Awaited<ReturnType<Env["REMEDIATION_WORKFLOW"]["create"]>>;
	try {
		instance = await env.REMEDIATION_WORKFLOW.create({ params });
	} catch (error) {
		console.error(JSON.stringify({ event: "workflow_create_failed", error: error instanceof Error ? error.message : String(error) }));
		return { ok: false, status: 503, error: WORKFLOW_UNAVAILABLE };
	}
	await stub.recordRun(instance.id);
	return { ok: true, id: instance.id, params: request, target: params.target, status: await instance.status() };
}

export async function listRuns(env: Env, sid: SessionId): Promise<RunView[]> {
	const { runIds } = await triage(env, sid).state();
	const runs = await Promise.all(runIds.map((id) => viewRun(env, sid, id)));
	return runs.filter((run) => run !== null);
}

export type SendResult = { ok: true; answer: ApprovalAnswer } | { ok: false; status: 400 | 404; error: string };

export async function ownedInstance(env: Env, sid: SessionId, id: string) {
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
	const run = projectRun(id, status, guardChecks, proposal, stabilizationWindow(env.VERIFY_STABILIZATION_SECONDS).seconds, output ?? null, error?.message ?? null, owned.startedAtMs);
	if (!run.awaitingApproval || run.proposal === null) return run;
	const actionId = proposedActionOf(run.proposal);
	if (actionId !== "rollback_config" && actionId !== "purge_price_cache" && actionId !== "enable_discounts_circuit_breaker") return run;
	const snapshot = await env.TARGET.inspectState(sid).catch(() => null);
	return snapshot === null ? run : { ...run, actionDiff: buildActionDiff(actionId, snapshot) };
}

/** The recent runs paused for a human, which a chat command may answer. */
export async function waitingRuns(env: Env, sid: SessionId): Promise<WaitingRun[]> {
	const runs = await listRuns(env, sid);
	return runs.flatMap((run) => {
		const waiting = run === null ? null : waitingRunOf(run);
		return waiting === null ? [] : [waiting];
	});
}
