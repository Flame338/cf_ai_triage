import { DurableObject } from "cloudflare:workers";
import { Lease } from "../../src/core/lease";
import type { RequestSource, TargetDeploy, TargetError, TargetRequest, TargetRollback, TargetStats } from "../../src/core/target-api";
import { RELEASES } from "./pricing";

const KEEP_ROWS = 500;
const RECENT_ERRORS = 50;
const RECENT_REQUESTS = 50;

/** Columns added to `requests` after it first shipped: a sandbox made before them gets them on next use. */
const REQUEST_COLUMNS: readonly [string, string][] = [
	["request_id", "TEXT"],
	["route", "TEXT"],
	["latency_ms", "INTEGER"],
	["config_version", "INTEGER"],
	["source", "TEXT"],
	["error", "TEXT"],
	["stack", "TEXT"],
	["worker_version", "TEXT"],
];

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
	id             INTEGER PRIMARY KEY AUTOINCREMENT,
	at             INTEGER NOT NULL,
	status         INTEGER NOT NULL,
	request_id     TEXT,
	route          TEXT,
	latency_ms     INTEGER,
	config_version INTEGER,
	source         TEXT,
	error          TEXT,
	stack          TEXT,
	worker_version TEXT
);
CREATE TABLE IF NOT EXISTS meta (
	key   TEXT PRIMARY KEY,
	value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS errors (
	id             INTEGER PRIMARY KEY AUTOINCREMENT,
	at             INTEGER NOT NULL,
	route          TEXT NOT NULL,
	message        TEXT NOT NULL,
	config_version INTEGER NOT NULL
);
`;

/** What the checkout API knows about one request when it records it. */
export interface RequestRecord {
	requestId: string;
	route: string;
	status: number;
	latencyMs: number;
	configVersion: number | null;
	source: RequestSource;
	error: { message: string; stack: string | null } | null;
	workerVersion: string | null;
}

export interface ActiveConfig {
	version: number;
	config: string;
}

/**
 * One visitor's checkout API state, named like their Triage sandbox, and deleted with it after a day of quiet.
 * An object named `capability:<token>` holds only the sandbox its token opens.
 */
export class TargetObject extends DurableObject<object> {
	private lease!: Lease;
	private migrated = false;

	constructor(ctx: DurableObjectState, env: object) {
		super(ctx, env);
		ctx.blockConcurrencyWhile(async () => {
			this.lease = await Lease.open(ctx.storage);
		});
	}

	async alarm(): Promise<void> {
		await this.ctx.storage.deleteAll();
		this.lease.clear();
		this.migrated = false;
	}

	activeConfig(): ActiveConfig {
		const sql = this.open();
		return sql.exec<{ version: number; config: string }>("SELECT version, config FROM deploys WHERE rolled_back_at IS NULL ORDER BY id DESC LIMIT 1").one();
	}

	deploy(version: number, fence: number): TargetDeploy {
		const release = RELEASES[version];
		if (release === undefined) throw new RangeError(`no config release v${version}`);
		const sql = this.open();
		if (!this.admits(sql, fence)) return { status: "superseded" };
		const atMs = Date.now();
		sql.exec("INSERT INTO deploys (version, config, deployed_at) VALUES (?, ?, ?)", version, JSON.stringify(release), atMs);
		return { status: "deployed", version, atMs };
	}

	/** Undoes the newest live deploy. The key makes a repeat return the first answer instead of undoing one more. */
	rollback(key: string, fence: number): TargetRollback {
		const sql = this.open();
		return this.ctx.storage.transactionSync((): TargetRollback => {
			const done = sql.exec<{ version: number; rolled_back_at: number }>("SELECT version, rolled_back_at FROM deploys WHERE rolled_back_by = ?", key).toArray();
			const live = sql.exec<{ id: number; version: number }>("SELECT id, version FROM deploys WHERE rolled_back_at IS NULL ORDER BY id DESC LIMIT 2").toArray();
			if (done.length > 0) return { status: "rolled_back", fromVersion: done[0].version, toVersion: live[0].version, atMs: done[0].rolled_back_at };
			if (!this.admits(sql, fence)) return { status: "superseded" };
			if (live.length < 2) return { status: "nothing_to_roll_back", activeVersion: live[0].version };
			const atMs = Date.now();
			sql.exec("UPDATE deploys SET rolled_back_by = ?, rolled_back_at = ? WHERE id = ?", key, atMs, live[0].id);
			return { status: "rolled_back", fromVersion: live[0].version, toVersion: live[1].version, atMs };
		});
	}

	private admits(sql: SqlStorage, fence: number): boolean {
		const newest = Number(sql.exec<{ value: string }>("SELECT value FROM meta WHERE key = 'fence'").toArray()[0]?.value ?? 0);
		if (fence < newest) return false;
		sql.exec("INSERT INTO meta (key, value) VALUES ('fence', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", String(fence));
		return true;
	}

	record(request: RequestRecord): void {
		const sql = this.open();
		const at = Date.now();
		sql.exec(
			"INSERT INTO requests (at, status, request_id, route, latency_ms, config_version, source, error, stack, worker_version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
			at,
			request.status,
			request.requestId,
			request.route,
			request.latencyMs,
			request.configVersion,
			request.source,
			request.error?.message ?? null,
			request.error?.stack ?? null,
			request.workerVersion,
		);
		sql.exec("DELETE FROM requests WHERE id <= (SELECT MAX(id) FROM requests) - ?", KEEP_ROWS);
		if (request.error === null || request.status < 500) return;
		sql.exec("INSERT INTO errors (at, route, message, config_version) VALUES (?, ?, ?, ?)", at, request.route, request.error.message, request.configVersion ?? 0);
		sql.exec("DELETE FROM errors WHERE id <= (SELECT MAX(id) FROM errors) - ?", KEEP_ROWS);
	}

	recentRequests(sinceMs: number): TargetRequest[] {
		type Row = { at: number; status: number; request_id: string; route: string; latency_ms: number; config_version: number | null; source: string; error: string | null; stack: string | null; worker_version: string | null };
		return this.open()
			.exec<Row>(
				"SELECT at, status, request_id, route, latency_ms, config_version, source, error, stack, worker_version FROM requests WHERE at >= ? AND request_id IS NOT NULL ORDER BY id DESC LIMIT ?",
				sinceMs,
				RECENT_REQUESTS,
			)
			.toArray()
			.reverse()
			.map((row) => ({
				requestId: row.request_id,
				atMs: row.at,
				route: row.route,
				status: row.status,
				latencyMs: row.latency_ms,
				configVersion: row.config_version,
				source: row.source === "public" ? "public" : "triage",
				error: row.error,
				stack: row.stack,
				workerVersion: row.worker_version,
			}));
	}

	/** This sandbox's capability token, made once and kept until the sandbox expires. */
	capabilityToken(): string {
		const sql = this.open();
		const existing = sql.exec<{ value: string }>("SELECT value FROM meta WHERE key = 'capability'").toArray()[0]?.value;
		if (existing !== undefined) return existing;
		const token = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
		sql.exec("INSERT INTO meta (key, value) VALUES ('capability', ?)", token);
		return token;
	}

	/** On a `capability:<token>` object: remembers which sandbox the token opens, and renews its lease. */
	bindCapability(sandbox: string): void {
		this.prepare().exec("INSERT INTO meta (key, value) VALUES ('sandbox', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", sandbox);
	}

	/** On a `capability:<token>` object: the sandbox it opens, or null. Writes nothing, so an unknown token leaves no state. */
	capabilitySandbox(): string | null {
		const sql = this.ctx.storage.sql;
		if (sql.exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'meta'").toArray().length === 0) return null;
		return sql.exec<{ value: string }>("SELECT value FROM meta WHERE key = 'sandbox'").toArray()[0]?.value ?? null;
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
		const sql = this.prepare();
		if (sql.exec("SELECT 1 FROM deploys LIMIT 1").toArray().length === 0) {
			sql.exec("INSERT INTO deploys (version, config, deployed_at) VALUES (1, ?, ?)", JSON.stringify(RELEASES[1]), Date.now());
		}
		return sql;
	}

	/** Creates the tables, adds any request columns an older sandbox lacks, and moves the expiry a day out. */
	private prepare(): SqlStorage {
		const sql = this.ctx.storage.sql;
		sql.exec(SCHEMA);
		if (!this.migrated) {
			const have = new Set(sql.exec<{ name: string }>("SELECT name FROM pragma_table_info('requests')").toArray().map((c) => c.name));
			for (const [name, type] of REQUEST_COLUMNS) if (!have.has(name)) sql.exec(`ALTER TABLE requests ADD COLUMN ${name} ${type}`);
			this.migrated = true;
		}
		this.lease.renew();
		return sql;
	}
}
