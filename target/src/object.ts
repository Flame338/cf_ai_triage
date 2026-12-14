import { DurableObject } from "cloudflare:workers";
import { renewedLease } from "../../src/core/lease";
import type { TargetError, TargetRollback, TargetStats } from "../../src/core/target-api";
import { RELEASES } from "./pricing";

const KEEP_ROWS = 500;
const RECENT_ERRORS = 50;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS deploys (
	id             INTEGER PRIMARY KEY AUTOINCREMENT,
	version        INTEGER NOT NULL,
	config         TEXT NOT NULL,
	deployed_at    INTEGER NOT NULL,
	rolled_back_by TEXT UNIQUE,
	rolled_back_at INTEGER
);
CREATE TABLE IF NOT EXISTS requests (
	id     INTEGER PRIMARY KEY AUTOINCREMENT,
	at     INTEGER NOT NULL,
	status INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS errors (
	id             INTEGER PRIMARY KEY AUTOINCREMENT,
	at             INTEGER NOT NULL,
	route          TEXT NOT NULL,
	message        TEXT NOT NULL,
	config_version INTEGER NOT NULL
);
`;

export interface ActiveConfig {
	version: number;
	config: string;
}

/** One visitor's checkout API state, named like their Triage sandbox, and deleted with it after a day of quiet. */
export class TargetObject extends DurableObject<object> {
	private leaseUntil: number | null = null;

	constructor(ctx: DurableObjectState, env: object) {
		super(ctx, env);
		ctx.blockConcurrencyWhile(async () => {
			this.leaseUntil = await ctx.storage.getAlarm();
		});
	}

	async alarm(): Promise<void> {
		await this.ctx.storage.deleteAll();
		this.leaseUntil = null;
	}

	activeConfig(): ActiveConfig {
		const sql = this.open();
		return sql.exec<{ version: number; config: string }>("SELECT version, config FROM deploys WHERE rolled_back_at IS NULL ORDER BY id DESC LIMIT 1").one();
	}

	deploy(version: number): { version: number; atMs: number } {
		const release = RELEASES[version];
		if (release === undefined) throw new RangeError(`no config release v${version}`);
		const sql = this.open();
		const atMs = Date.now();
		sql.exec("INSERT INTO deploys (version, config, deployed_at) VALUES (?, ?, ?)", version, JSON.stringify(release), atMs);
		return { version, atMs };
	}

	/** Undoes the newest live deploy. The key makes a repeat return the first answer instead of undoing one more. */
	rollback(key: string): TargetRollback {
		const sql = this.open();
		return this.ctx.storage.transactionSync((): TargetRollback => {
			const done = sql.exec<{ version: number; rolled_back_at: number }>("SELECT version, rolled_back_at FROM deploys WHERE rolled_back_by = ?", key).toArray();
			const live = sql.exec<{ id: number; version: number }>("SELECT id, version FROM deploys WHERE rolled_back_at IS NULL ORDER BY id DESC LIMIT 2").toArray();
			if (done.length > 0) return { status: "rolled_back", fromVersion: done[0].version, toVersion: live[0].version, atMs: done[0].rolled_back_at };
			if (live.length < 2) return { status: "nothing_to_roll_back", activeVersion: live[0].version };
			const atMs = Date.now();
			sql.exec("UPDATE deploys SET rolled_back_by = ?, rolled_back_at = ? WHERE id = ?", key, atMs, live[0].id);
			return { status: "rolled_back", fromVersion: live[0].version, toVersion: live[1].version, atMs };
		});
	}

	record(status: number, error: { route: string; message: string; configVersion: number } | null): void {
		const sql = this.open();
		const at = Date.now();
		sql.exec("INSERT INTO requests (at, status) VALUES (?, ?)", at, status);
		sql.exec("DELETE FROM requests WHERE id <= (SELECT MAX(id) FROM requests) - ?", KEEP_ROWS);
		if (error === null) return;
		sql.exec("INSERT INTO errors (at, route, message, config_version) VALUES (?, ?, ?, ?)", at, error.route, error.message, error.configVersion);
		sql.exec("DELETE FROM errors WHERE id <= (SELECT MAX(id) FROM errors) - ?", KEEP_ROWS);
	}

	recentErrors(sinceMs: number): TargetError[] {
		return this.open()
			.exec<{ at: number; route: string; message: string; config_version: number }>(
				"SELECT at, route, message, config_version FROM errors WHERE at >= ? ORDER BY id DESC LIMIT ?",
				sinceMs,
				RECENT_ERRORS,
			)
			.toArray()
			.reverse()
			.map((row) => ({ atMs: row.at, route: row.route, message: row.message, configVersion: row.config_version }));
	}

	stats(sinceMs: number): TargetStats {
		return this.open()
			.exec<{ requests: number; errors5xx: number }>("SELECT COUNT(*) AS requests, COALESCE(SUM(status >= 500), 0) AS errors5xx FROM requests WHERE at >= ?", sinceMs)
			.one();
	}

	/** Creates the tables and the first deploy, v1, on first use or after expiry, and moves the expiry a day out. */
	private open(): SqlStorage {
		const sql = this.ctx.storage.sql;
		sql.exec(SCHEMA);
		if (sql.exec("SELECT 1 FROM deploys LIMIT 1").toArray().length === 0) {
			sql.exec("INSERT INTO deploys (version, config, deployed_at) VALUES (1, ?, ?)", JSON.stringify(RELEASES[1]), Date.now());
		}
		const next = renewedLease(this.leaseUntil, Date.now());
		if (next !== null) {
			this.leaseUntil = next;
			void this.ctx.storage.setAlarm(next);
		}
		return sql;
	}
}
