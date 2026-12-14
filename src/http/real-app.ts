import type { SessionId } from "../core/boundaries";
import type { ChaosResult } from "../core/console";
import { BROKEN_CONFIG_VERSION, type TargetApi } from "../core/target-api";
import { sendBurst } from "../remediation/service-target";
import type { triage } from "./runs";

export type BreakResult = ChaosResult | { ok: false; unavailable: string };

const HEALTHY_CONFIG_VERSION = 1;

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
		return { ok: false, unavailable: `the checkout API did not answer: ${error instanceof Error ? error.message : String(error)}` };
	}
}

/** Reset Sandbox puts the visitor's checkout API back on the good config too; if it does not answer, the reset still stands. */
export async function restoreRealApp(checkout: TargetApi, sid: SessionId): Promise<void> {
	await checkout.deploy(sid, HEALTHY_CONFIG_VERSION).catch(() => undefined);
}
