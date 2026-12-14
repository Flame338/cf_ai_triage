import { burstIdPrefix, MAX_CHAOS_ROWS, type Health } from "../core/chaos";
import { errorLines, requestLines } from "../core/real-target";
import type { TargetError, TargetRequest } from "../core/target-api";
import { trimChaosLogs, writeDocument } from "../store/documents";
import { ensureOpenIncident, nextBurstNumber, readBurstNumber, readHealth, writeHealth } from "../store/state";
import type { Injected, Written } from "./simulator";

/** Opens a bad_config_deploy incident from errors the checkout API really logged, and copies them in as log lines for search and the console. */
export function recordRealBurst(storage: DurableObjectStorage, errors: readonly TargetError[], startedAtMs: number): Injected {
	const sql = storage.sql;
	return storage.transactionSync(() => {
		const health = readHealth(sql);
		if (health.status !== "HEALTHY") return { ok: false, health };
		const burst = nextBurstNumber(sql);
		const docs = errorLines(errors, burstIdPrefix(burst));
		for (const doc of docs) writeDocument(sql, doc);
		const trimmed = trimChaosLogs(sql, MAX_CHAOS_ROWS);
		const degraded: Health = { status: "DEGRADED", failureType: "bad_config_deploy", startedAtMs };
		writeHealth(sql, degraded);
		ensureOpenIncident(sql, degraded);
		return { ok: true, burst, docs, trimmed };
	});
}

export function recordVerifyRequests(storage: DurableObjectStorage, requests: readonly TargetRequest[]): Written {
	const sql = storage.sql;
	return storage.transactionSync(() => {
		const docs = requestLines(requests, `${burstIdPrefix(readBurstNumber(sql))}verify-`);
		for (const doc of docs) writeDocument(sql, doc);
		return { docs, trimmed: trimChaosLogs(sql, MAX_CHAOS_ROWS) };
	});
}
