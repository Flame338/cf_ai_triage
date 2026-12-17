import { DurableObject } from "cloudflare:workers";
import { Lease } from "../../src/core/lease";
import { UPSTREAM_SERVICE, type UpstreamBreak, type UpstreamHealth, type UpstreamReset } from "../../src/core/target-api";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (
	key   TEXT PRIMARY KEY,
	value TEXT NOT NULL
);
`;

const LIVE_DISCOUNT = 15;

export type StoredDiscountQuote =
	| { ok: true; service: string; status: 200; discount: number }
	| { ok: false; service: string; status: 503; error: string };

/** One visitor's upstream discounts state, bulkhead-isolated by sandbox and expired after a day of quiet. */
export class DiscountsObject extends DurableObject<object> {
	private lease!: Lease;

	constructor(ctx: DurableObjectState, env: object) {
		super(ctx, env);
		ctx.blockConcurrencyWhile(async () => {
			this.lease = await Lease.open(ctx.storage);
		});
	}

	async alarm(): Promise<void> {
		await this.ctx.storage.deleteAll();
		this.lease.clear();
	}

	quote(_sku: string): StoredDiscountQuote {
		const sql = this.open();
		const state = sql.exec<{ value: string }>("SELECT value FROM meta WHERE key = 'state'").toArray()[0]?.value ?? "healthy";
		if (state === "outage") {
			return { ok: false, service: UPSTREAM_SERVICE, status: 503, error: "upstream discounts store unavailable" };
		}
		return { ok: true, service: UPSTREAM_SERVICE, status: 200, discount: LIVE_DISCOUNT };
	}

	break(fence: number): UpstreamBreak {
		const sql = this.open();
		return this.ctx.storage.transactionSync((): UpstreamBreak => {
			if (!this.admits(sql, fence)) return { status: "superseded" };
			const atMs = Date.now();
			sql.exec("INSERT INTO meta (key, value) VALUES ('state', 'outage') ON CONFLICT (key) DO UPDATE SET value = excluded.value");
			return { status: "broken", atMs };
		});
	}

	reset(fence: number): UpstreamReset {
		const sql = this.open();
		return this.ctx.storage.transactionSync((): UpstreamReset => {
			if (!this.admits(sql, fence)) return { status: "superseded" };
			const atMs = Date.now();
			sql.exec("INSERT INTO meta (key, value) VALUES ('state', 'healthy') ON CONFLICT (key) DO UPDATE SET value = excluded.value");
			return { status: "reset", atMs };
		});
	}

	health(): UpstreamHealth {
		const sql = this.open();
		const state = sql.exec<{ value: string }>("SELECT value FROM meta WHERE key = 'state'").toArray()[0]?.value ?? "healthy";
		return { service: UPSTREAM_SERVICE, status: state === "outage" ? "outage" : "healthy" };
	}

	private admits(sql: SqlStorage, fence: number): boolean {
		const newest = Number(sql.exec<{ value: string }>("SELECT value FROM meta WHERE key = 'fence'").toArray()[0]?.value ?? 0);
		if (fence < newest) return false;
		sql.exec("INSERT INTO meta (key, value) VALUES ('fence', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", String(fence));
		return true;
	}

	private open(): SqlStorage {
		const sql = this.ctx.storage.sql;
		sql.exec(SCHEMA);
		this.lease.renew();
		return sql;
	}
}
