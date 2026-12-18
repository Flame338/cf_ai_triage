import { DEFAULT_REMEDIATION_REQUEST, type SessionId } from "../core/boundaries";
import { evaluateSlo, LONG_WINDOW_MS, sliVerdict, withProbe, type AutoTriageOutcome, type Probe, type SloStatus, type TrafficTick } from "../core/slo";
import { capabilityUrl, TARGET_HEADERS } from "../core/target-api";
import { admit } from "./admission";
import { startRun, triage } from "./runs";

/** Any origin works: the service binding delivers the request to the checkout API's own public handler. */
const PROBE_ORIGIN = "https://checkout.internal";

export type TickResult = { ok: true; tick: TrafficTick } | { ok: false; unavailable: string };

/** Sends one request through the checkout API's public capability route, as a visitor's browser would, and reads back what the API recorded. */
async function probe(env: Env, sid: SessionId): Promise<{ probe: Probe; body: string }> {
	const token = await env.TARGET.capabilityToken(sid);
	const started = Date.now();
	const response = await env.TARGET.fetch(capabilityUrl(PROBE_ORIGIN, token), { cache: "no-store" });
	const body = await response.text();
	const status = response.status;
	const verdict = status === 429 ? "rate_limited" : (sliVerdict({ route: "GET /price", status, responseBody: body }) ?? "other");
	return { probe: { atMs: started, status, latencyMs: Date.now() - started, requestId: response.headers.get(TARGET_HEADERS.requestId), verdict }, body };
}

/**
 * One console traffic tick: a real request to the visitor's checkout API, the SLO over everything the API served in the
 * last minute (probes, bursts, verify traffic and anyone's curl), and, when the alert fires, at most one automatic run per incident.
 */
export async function trafficTick(env: Env, sid: SessionId): Promise<TickResult> {
	let sent: Probe;
	let slo: SloStatus;
	try {
		const probed = await probe(env, sid);
		sent = probed.probe;
		const now = Date.now();
		slo = evaluateSlo(withProbe(await env.TARGET.recentRequests(sid, now - LONG_WINDOW_MS), sent, probed.body), now);
	} catch (error) {
		return { ok: false, unavailable: `the checkout API did not answer: ${error instanceof Error ? error.message : String(error)}` };
	}
	return { ok: true, tick: { probe: sent, slo, autoTriage: await autoTriage(env, sid, slo.firing) } };
}

async function autoTriage(env: Env, sid: SessionId, firing: boolean): Promise<AutoTriageOutcome> {
	const sandbox = triage(env, sid);
	const { decision } = await sandbox.autoTriage({ type: "claim", firing });
	if (decision === null || !decision.start) return { started: false, reason: decision?.reason ?? "not_firing" };
	const release = () => sandbox.autoTriage({ type: "release", burst: decision.burst });
	const admitted = await admit(env.AI_LIMITER, sid, "AI requests");
	if (!admitted.admitted) {
		await release();
		return { started: false, reason: "rate_limited" };
	}
	const started = await startRun(env, sid, DEFAULT_REMEDIATION_REQUEST);
	if (!started.ok) {
		await release();
		return { started: false, reason: "workflow_unavailable" };
	}
	await sandbox.autoTriage({ type: "confirm", burst: decision.burst, runId: started.id });
	console.log(JSON.stringify({ event: "auto_triage_started", runId: started.id, burst: decision.burst }));
	return { started: true, runId: started.id };
}
