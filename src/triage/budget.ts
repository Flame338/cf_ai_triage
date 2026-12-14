import { DurableObject } from "cloudflare:workers";
import { decodeDailyNeurons } from "../core/boundaries";
import { AI_CALL_NEURONS, utcDay } from "../core/budget";
import { chargeDay, migrateBudget } from "../store/budget";

export interface BudgetCharge {
	ok: boolean;
	/** Neurons charged today, after this call. */
	used: number;
	cap: number;
}

/**
 * The one global count of Workers AI spend, as the singleton named AI_BUDGET_NAME. Every sandbox and every
 * workflow run asks it before calling the model, and calls run one at a time, so the cap holds exactly.
 */
export class AiBudget extends DurableObject<Env> {
	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env);
		ctx.blockConcurrencyWhile(async () => migrateBudget(ctx.storage.sql));
	}

	/** Charges one model call, or refuses once the day's cap would be passed. A misconfigured cap refuses everything. */
	take(neurons: number = AI_CALL_NEURONS): BudgetCharge {
		const cap = decodeDailyNeurons(this.env.AI_DAILY_NEURONS);
		if (!cap.ok) {
			console.error(JSON.stringify({ event: "invalid_ai_budget", error: cap.error }));
			return { ok: false, used: 0, cap: 0 };
		}
		const sql = this.ctx.storage.sql;
		const result = this.ctx.storage.transactionSync(() => chargeDay(sql, utcDay(Date.now()), neurons, cap.value));
		return { ...result, cap: cap.value };
	}
}
