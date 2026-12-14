import { AI_BUDGET_EXHAUSTED, AI_BUDGET_NAME, secondsUntilNextUtcDay } from "../core/budget";

/** Every limiter in wrangler.jsonc counts over 60 seconds, so that is the longest a refused caller waits. */
const LIMIT_PERIOD_S = 60;

/** RFC 6585 429 with Retry-After and a JSON reason. */
export function tooManyRequests(error: string, retryAfterS = LIMIT_PERIOD_S): Response {
	return Response.json({ error, retryAfterSeconds: retryAfterS }, { status: 429, headers: { "Retry-After": String(retryAfterS) } });
}

/** Null when `key` is under `limiter`'s rate, else the 429 to send. */
export async function admit(limiter: RateLimit, key: string, what: string): Promise<Response | null> {
	const { success } = await limiter.limit({ key });
	return success ? null : tooManyRequests(`too many ${what} from this sandbox; retry in ${LIMIT_PERIOD_S} seconds`);
}

/**
 * Charges one model call to the global AI budget. Null means go ahead; past the day's cap, or if the
 * budget cannot be read, the caller gets a 503 instead (fail closed).
 */
export async function admitAi(env: Env): Promise<Response | null> {
	let ok = false;
	try {
		ok = (await env.AI_BUDGET.getByName(AI_BUDGET_NAME).take()).ok;
	} catch (error) {
		console.error(JSON.stringify({ event: "ai_budget_unavailable", error: error instanceof Error ? error.message : String(error) }));
	}
	if (ok) return null;
	const retryAfterS = secondsUntilNextUtcDay(Date.now());
	return Response.json({ error: AI_BUDGET_EXHAUSTED, retryAfterSeconds: retryAfterS }, { status: 503, headers: { "Retry-After": String(retryAfterS) } });
}
