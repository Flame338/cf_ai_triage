import type { SessionId } from "../core/boundaries";
import { capabilityUrl, type TargetApi, type TargetRequest } from "../core/target-api";

export type Unavailable = { unavailable: string };

const unavailable = (error: unknown): Unavailable => ({ unavailable: `the checkout API did not answer: ${error instanceof Error ? error.message : String(error)}` });

export async function realAppRequests(checkout: TargetApi, sid: SessionId): Promise<{ requests: TargetRequest[] } | Unavailable> {
	try {
		return { requests: await checkout.recentRequests(sid, 0) };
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
