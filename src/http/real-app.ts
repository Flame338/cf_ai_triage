import type { SessionId } from "../core/boundaries";
import { capabilityUrl, type TargetApi, type TargetRequest } from "../core/target-api";

/** How far back the evidence list reaches: past a break, a remediation and a few calls of your own. */
const EVIDENCE_WINDOW_MS = 15 * 60_000;

export type Unavailable = { unavailable: string };

const unavailable = (error: unknown): Unavailable => ({ unavailable: `the checkout API did not answer: ${error instanceof Error ? error.message : String(error)}` });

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
