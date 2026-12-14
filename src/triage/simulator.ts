import { buildBurst, buildPostActionLines, isSimulatedFailureType, MAX_CHAOS_ROWS, type Health, type PostActionScenario } from "../core/chaos";
import type { Document, SimulatedFailureType } from "../core/seed";
import type { LineCount } from "../core/effects";
import { countChaosLogsAfter, trimChaosLogs, writeDocument } from "../store/documents";
import { ensureOpenIncident, nextBurstNumber, readBurstNumber, readHealth, writeHealth } from "../store/state";

export interface Written {
	docs: Document[];
	trimmed: string[];
}

export type Injected = ({ ok: true; burst: number } & Written) | { ok: false; health: Health };

export function injectBurst(storage: DurableObjectStorage, failureType: SimulatedFailureType, nowMs: number): Injected {
	const sql = storage.sql;
	return storage.transactionSync(() => {
		const health = readHealth(sql);
		if (health.status !== "HEALTHY") return { ok: false, health };
		const burst = nextBurstNumber(sql);
		const docs = buildBurst(failureType, burst, nowMs);
		for (const doc of docs) writeDocument(sql, doc);
		const trimmed = trimChaosLogs(sql, MAX_CHAOS_ROWS);
		const degraded: Health = { status: "DEGRADED", failureType, startedAtMs: nowMs };
		writeHealth(sql, degraded);
		ensureOpenIncident(sql, degraded);
		return { ok: true, burst, docs, trimmed };
	});
}

export function writePostActionLines(storage: DurableObjectStorage, runId: string, appliedAtMs: number, scenario: PostActionScenario): Written {
	const sql = storage.sql;
	return storage.transactionSync(() => {
		const { failureType } = readHealth(sql);
		if (!isSimulatedFailureType(failureType)) return { docs: [], trimmed: [] };
		const docs = buildPostActionLines({ failureType, burst: readBurstNumber(sql), runId, scenario, appliedAtMs });
		for (const doc of docs) writeDocument(sql, doc);
		return { docs, trimmed: trimChaosLogs(sql, MAX_CHAOS_ROWS) };
	});
}

export function observePostActionLines(sql: SqlStorage, appliedAtMs: number): LineCount {
	return countChaosLogsAfter(sql, appliedAtMs);
}
