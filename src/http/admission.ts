import { AI_BUDGET_EXHAUSTED, AI_BUDGET_NAME, secondsUntilNextUtcDay } from "../core/budget";

// scripts/check-architecture.mjs fails unless every ratelimits period in wrangler.jsonc equals this.
const LIMIT_PERIOD_S = 60;

export type Admission = { admitted: true } | { admitted: false; response: Response };
const ADMITTED: Admission = { admitted: true };

export function tooManyRequests(error: string, retryAfterS = LIMIT_PERIOD_S): Response {
	return Response.json({ error, retryAfterSeconds: retryAfterS }, { status: 429, headers: { "Retry-After": String(retryAfterS) } });
}

export async function admit(limiter: RateLimit, key: string, what: string): Promise<Admission> {
	const { success } = await limiter.limit({ key });
	return success ? ADMITTED : { admitted: false, response: tooManyRequests(`too many ${what} from this sandbox; retry in ${LIMIT_PERIOD_S} seconds`) };
}

export async function admitAi(env: Env, neurons: number): Promise<Admission> {
	let ok = false;
	try {
		ok = (await env.AI_BUDGET.getByName(AI_BUDGET_NAME).take(neurons)).ok;
	} catch (error) {
		console.error(JSON.stringify({ event: "ai_budget_unavailable", error: error instanceof Error ? error.message : String(error) }));
	}
	if (ok) return ADMITTED;
	const retryAfterS = secondsUntilNextUtcDay(Date.now());
	const response = Response.json({ error: AI_BUDGET_EXHAUSTED, retryAfterSeconds: retryAfterS }, { status: 503, headers: { "Retry-After": String(retryAfterS) } });
	return { admitted: false, response };
}
