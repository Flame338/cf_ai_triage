import type { SessionId } from "../core/boundaries";
import type { ChaosResult } from "../core/console";
import { BROKEN_CONFIG_VERSION, capabilityUrl, type TargetApi, type TargetRequest } from "../core/target-api";
import { sendBurst } from "../remediation/service-target";
import type { triage } from "./runs";

export type BreakResult = ChaosResult | { ok: false; unavailable: string };

const HEALTHY_CONFIG_VERSION = 1;
/** How far back the evidence list reaches: past a break, a remediation and a few calls of your own. */
const EVIDENCE_WINDOW_MS = 15 * 60_000;

export type Unavailable = { unavailable: string };

const unavailable = (error: unknown): Unavailable => ({ unavailable: `the checkout API did not answer: ${error instanceof Error ? error.message : String(error)}` });

/**
 * "Break the real app": pushes the bad config to this visitor's checkout API, sends it a burst of real requests,
 * and opens the incident from the errors it logged. Nothing is pushed while an incident is already open.
 */
export async function breakRealApp(checkout: TargetApi, sandbox: ReturnType<typeof triage>, sid: SessionId): Promise<BreakResult> {
	const { health } = await sandbox.state();
	if (health.status !== "HEALTHY") return { ok: false, health };
	try {
		const deployed = await checkout.deploy(sid, BROKEN_CONFIG_VERSION);
		await sendBurst(checkout, sid);
		const errors = await checkout.recentErrors(sid, deployed.atMs);
		return await sandbox.chaos({ errors, startedAtMs: deployed.atMs });
	} catch (error) {
		return { ok: false, ...unavailable(error) };
	}
}

/** Reset Sandbox puts the visitor's checkout API back on the good config too; if it does not answer, the reset still stands. */
export async function restoreRealApp(checkout: TargetApi, sid: SessionId): Promise<void> {
	await checkout.deploy(sid, HEALTHY_CONFIG_VERSION).catch(() => undefined);
}

/** The requests this visitor's checkout API recorded lately, as it recorded them: Triage's bursts and the visitor's own calls. */
export async function realAppRequests(checkout: TargetApi, sid: SessionId, nowMs: number): Promise<{ requests: TargetRequest[] } | Unavailable> {
	try {
		return { requests: await checkout.recentRequests(sid, nowMs - EVIDENCE_WINDOW_MS) };
	} catch (error) {
		return unavailable(error);
	}
}

/** The capability URL that lets this visitor call their own checkout API from their browser, at the API's own address. */
export async function realAppCapability(checkout: TargetApi, sid: SessionId, origin: string): Promise<{ url: string } | Unavailable> {
	try {
		return { url: capabilityUrl(origin, await checkout.capabilityToken(sid)) };
	} catch (error) {
		return unavailable(error);
	}
}
