import { DurableObject } from "cloudflare:workers";
import { Lease } from "../../src/core/lease";
import { TARGET_SKUS, type PricingMode, type RequestSource, type TargetCachePoison, type TargetCachePurge, type TargetCircuitBreaker, type TargetDeploy, type TargetError, type TargetRequest, type TargetReset, type TargetRollback, type TargetStateSnapshot, type TargetStats } from "../../src/core/target-api";
import { CORRUPT_CACHE_PAYLOAD, parseCachedPrice, RELEASES } from "./pricing";

const KEEP_ROWS = 500;
const RECENT_ERRORS = 50;
const RECENT_REQUESTS = 50;

const REQUEST_COLUMNS: readonly [string, string][] = [
	["request_id", "TEXT"],
	["route", "TEXT"],
	["latency_ms", "INTEGER"],
	["config_version", "INTEGER"],
	["source", "TEXT"],
	["error", "TEXT"],
	["stack", "TEXT"],
	["worker_version", "TEXT"],
	["upstream_service", "TEXT"],
	["upstream_status", "INTEGER"],
	["upstream_latency_ms", "INTEGER"],
	["pricing_mode", "TEXT"],
	["response_body", "TEXT"],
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
	worker_version TEXT,
	upstream_service TEXT,
	upstream_status INTEGER,
	upstream_latency_ms INTEGER,
	pricing_mode TEXT,
	response_body TEXT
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
CREATE TABLE IF NOT EXISTS price_cache (
	sku            TEXT NOT NULL,
	config_version INTEGER NOT NULL,
	payload        TEXT NOT NULL,
	updated_at     INTEGER NOT NULL,
	PRIMARY KEY (sku, config_version)
);
CREATE TABLE IF NOT EXISTS effects (
	key        TEXT PRIMARY KEY,
	action     TEXT NOT NULL,
	fence      INTEGER NOT NULL,
	result     TEXT NOT NULL,
	applied_at INTEGER NOT NULL
);
`;

export interface RequestRecord {
	requestId: string;
	route: string;
	status: number;
	latencyMs: number;
	configVersion: number | null;
	source: RequestSource;
	error: { message: string; stack: string | null } | null;
	workerVersion: string | null;
	upstreamService?: string | null;
	upstreamStatus?: number | null;
	upstreamLatencyMs?: number | null;
	pricingMode?: PricingMode | null;
	responseBody?: string | null;
}

export interface ActiveConfig {
	version: number;
	config: string;
}

export interface PricingState extends ActiveConfig {
	cachedPayload: string | null;
	circuitBreakerOpen: boolean;
}

function decodePurgeReceipt(raw: string): TargetCachePurge {
	const parsed: unknown = JSON.parse(raw);
	if (typeof parsed !== "object" || parsed === null || !("clearedRows" in parsed) || typeof parsed.clearedRows !== "number" || !("atMs" in parsed) || typeof parsed.atMs !== "number") {
		throw new Error("corrupt purge receipt");
	}
	return { status: "purged", clearedRows: parsed.clearedRows, atMs: parsed.atMs };
}

function decodeCircuitBreakerReceipt(raw: string): TargetCircuitBreaker {
	const parsed: unknown = JSON.parse(raw);
	if (typeof parsed !== "object" || parsed === null || !("atMs" in parsed) || typeof parsed.atMs !== "number") {
		throw new Error("corrupt circuit breaker receipt");
	}
	return { status: "opened", mode: "fallback", atMs: parsed.atMs };
}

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

	readPricingState(sku: string): PricingState {
		const sql = this.open();
		const active = sql.exec<{ version: number; config: string }>("SELECT version, config FROM deploys WHERE rolled_back_at IS NULL ORDER BY id DESC LIMIT 1").one();
		const cached = sql.exec<{ payload: string }>("SELECT payload FROM price_cache WHERE sku = ? AND config_version = ?", sku, active.version).toArray()[0]?.payload ?? null;
		const breaker = sql.exec<{ value: string }>("SELECT value FROM meta WHERE key = 'circuit_breaker'").toArray()[0]?.value === "open";
		return { ...active, cachedPayload: cached, circuitBreakerOpen: breaker };
	}

	inspectState(): TargetStateSnapshot {
		const sql = this.open();
		const deploys = sql.exec<{ version: number; config: string }>("SELECT version, config FROM deploys WHERE rolled_back_at IS NULL ORDER BY id DESC LIMIT 2").toArray();
		const cache = sql.exec<{ sku: string; payload: string }>("SELECT sku, payload FROM price_cache").toArray();
		let corruptCacheRows = 0;
		for (const row of cache) {
			try {
				parseCachedPrice(row.sku, row.payload);
			} catch {
				corruptCacheRows++;
			}
		}
		const circuitBreakerOpen = sql.exec<{ value: string }>("SELECT value FROM meta WHERE key = 'circuit_breaker'").toArray()[0]?.value === "open";
		return {
			activeDeploy: deploys[0],
			rollbackDeploy: deploys[1] ?? null,
			cacheRows: cache.length,
			corruptCacheRows,
			circuitBreakerOpen,
		};
	}

	putCachedPrice(sku: string, configVersion: number, payload: string): void {
		const sql = this.open();
		sql.exec("INSERT OR IGNORE INTO price_cache (sku, config_version, payload, updated_at) VALUES (?, ?, ?, ?)", sku, configVersion, payload, Date.now());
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

	poisonCache(fence: number): TargetCachePoison {
		const sql = this.open();
		return this.ctx.storage.transactionSync((): TargetCachePoison => {
			if (!this.admits(sql, fence)) return { status: "superseded" };
			const active = sql.exec<{ version: number }>("SELECT version FROM deploys WHERE rolled_back_at IS NULL ORDER BY id DESC LIMIT 1").one();
			const atMs = Date.now();
			for (const sku of TARGET_SKUS) {
				sql.exec(
					"INSERT INTO price_cache (sku, config_version, payload, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (sku, config_version) DO UPDATE SET payload = excluded.payload, updated_at = excluded.updated_at",
					sku,
					active.version,
					CORRUPT_CACHE_PAYLOAD,
					atMs,
				);
			}
			return { status: "poisoned", poisonedRows: TARGET_SKUS.length, atMs };
		});
	}

	purgeCache(key: string, fence: number): TargetCachePurge {
		return this.runEffect(key, fence, "purge_price_cache", decodePurgeReceipt, (sql, atMs) => {
			const clearedRows = sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM price_cache").one().n;
			sql.exec("DELETE FROM price_cache");
			return { status: "purged", clearedRows, atMs };
		});
	}

	prepareUpstreamBreak(fence: number): { status: "ready" } | { status: "superseded" } {
		const sql = this.open();
		return this.ctx.storage.transactionSync((): { status: "ready" } | { status: "superseded" } => {
			if (!this.admits(sql, fence)) return { status: "superseded" };
			sql.exec("INSERT INTO meta (key, value) VALUES ('circuit_breaker', 'closed') ON CONFLICT (key) DO UPDATE SET value = excluded.value");
			return { status: "ready" };
		});
	}

	enableCircuitBreaker(key: string, fence: number): TargetCircuitBreaker {
		return this.runEffect(key, fence, "enable_discounts_circuit_breaker", decodeCircuitBreakerReceipt, (sql, atMs) => {
			sql.exec("INSERT INTO meta (key, value) VALUES ('circuit_breaker', 'open') ON CONFLICT (key) DO UPDATE SET value = excluded.value");
			return { status: "opened", mode: "fallback", atMs };
		});
	}

	private runEffect<T>(key: string, fence: number, action: string, decode: (raw: string) => T, apply: (sql: SqlStorage, atMs: number) => T): T | { status: "superseded" } {
		const sql = this.open();
		return this.ctx.storage.transactionSync((): T | { status: "superseded" } => {
			const done = sql.exec<{ result: string }>("SELECT result FROM effects WHERE key = ?", key).toArray();
			if (done.length > 0) return decode(done[0].result);
			if (!this.admits(sql, fence)) return { status: "superseded" };
			const atMs = Date.now();
			const receipt = apply(sql, atMs);
			sql.exec("INSERT INTO effects (key, action, fence, result, applied_at) VALUES (?, ?, ?, ?, ?)", key, action, fence, JSON.stringify(receipt), atMs);
			return receipt;
		});
	}

	reset(fence: number): TargetReset {
		const sql = this.open();
		return this.ctx.storage.transactionSync((): TargetReset => {
			if (!this.admits(sql, fence)) return { status: "superseded" };
			const atMs = Date.now();
			const clearedCacheRows = sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM price_cache").one().n;
			sql.exec("DELETE FROM price_cache");
			sql.exec("INSERT INTO meta (key, value) VALUES ('circuit_breaker', 'closed') ON CONFLICT (key) DO UPDATE SET value = excluded.value");
			sql.exec("INSERT INTO deploys (version, config, deployed_at) VALUES (?, ?, ?)", 1, JSON.stringify(RELEASES[1]), atMs);
			return { status: "reset", version: 1, clearedCacheRows, atMs };
		});
	}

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
			"INSERT INTO requests (at, status, request_id, route, latency_ms, config_version, source, error, stack, worker_version, upstream_service, upstream_status, upstream_latency_ms, pricing_mode, response_body) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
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
			request.upstreamService ?? null,
			request.upstreamStatus ?? null,
			request.upstreamLatencyMs ?? null,
			request.pricingMode ?? null,
			request.responseBody ?? null,
		);
		sql.exec("DELETE FROM requests WHERE id <= (SELECT MAX(id) FROM requests) - ?", KEEP_ROWS);
		if (request.error === null || request.status < 500) return;
		sql.exec("INSERT INTO errors (at, route, message, config_version) VALUES (?, ?, ?, ?)", at, request.route, request.error.message, request.configVersion ?? 0);
		sql.exec("DELETE FROM errors WHERE id <= (SELECT MAX(id) FROM errors) - ?", KEEP_ROWS);
	}

	recentRequests(sinceMs: number): TargetRequest[] {
		type Row = {
			at: number;
			status: number;
			request_id: string;
			route: string;
			latency_ms: number;
			config_version: number | null;
			source: string;
			error: string | null;
			stack: string | null;
			worker_version: string | null;
			upstream_service: string | null;
			upstream_status: number | null;
			upstream_latency_ms: number | null;
			pricing_mode: string | null;
			response_body: string | null;
		};
		return this.open()
			.exec<Row>(
				"SELECT at, status, request_id, route, latency_ms, config_version, source, error, stack, worker_version, upstream_service, upstream_status, upstream_latency_ms, pricing_mode, response_body FROM requests WHERE at >= ? AND request_id IS NOT NULL ORDER BY id DESC LIMIT ?",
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
				upstreamService: row.upstream_service,
				upstreamStatus: row.upstream_status,
				upstreamLatencyMs: row.upstream_latency_ms,
				pricingMode: row.pricing_mode === "fallback" ? "fallback" : row.pricing_mode === "live" ? "live" : null,
				responseBody: row.response_body,
			}));
	}

	capabilityToken(): string {
		const sql = this.open();
		const existing = sql.exec<{ value: string }>("SELECT value FROM meta WHERE key = 'capability'").toArray()[0]?.value;
		if (existing !== undefined) return existing;
		const token = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
		sql.exec("INSERT INTO meta (key, value) VALUES ('capability', ?)", token);
		return token;
	}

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

	private open(): SqlStorage {
		const sql = this.prepare();
		if (sql.exec("SELECT 1 FROM deploys LIMIT 1").toArray().length === 0) {
			sql.exec("INSERT INTO deploys (version, config, deployed_at) VALUES (1, ?, ?)", JSON.stringify(RELEASES[1]), Date.now());
		}
		return sql;
	}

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
