import { DurableObject } from "cloudflare:workers";
import { decodeDailyNeurons } from "../core/boundaries";
import { utcDay } from "../core/budget";
import { chargeDay, deleteDaysBefore, migrateBudget } from "../store/budget";

export interface BudgetCharge {
	ok: boolean;
	used: number;
	cap: number;
}

export class AiBudget extends DurableObject<Env> {
	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env);
		ctx.blockConcurrencyWhile(async () => migrateBudget(ctx.storage.sql));
	}

	take(neurons: number): BudgetCharge {
		const cap = decodeDailyNeurons(this.env.AI_DAILY_NEURONS);
		if (!cap.ok) {
			console.error(JSON.stringify({ event: "invalid_ai_budget", error: cap.error }));
			return { ok: false, used: 0, cap: 0 };
		}
		const sql = this.ctx.storage.sql;
		const day = utcDay(Date.now());
		const result = this.ctx.storage.transactionSync(() => {
			deleteDaysBefore(sql, day);
			return chargeDay(sql, day, neurons, cap.value);
		});
		return { ...result, cap: cap.value };
	}
}
