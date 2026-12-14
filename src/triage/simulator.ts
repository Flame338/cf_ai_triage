import { buildPostActionLines, isSimulatedFailureType, MAX_CHAOS_ROWS, type PostActionScenario } from "../core/chaos";
import type { Document } from "../core/seed";
import type { LineCount } from "../core/effects";
import { countChaosLogsAfter, trimChaosLogs, writeDocument } from "../store/documents";
import { readBurstNumber, readHealth } from "../store/state";

export interface Written {
	docs: Document[];
	trimmed: string[];
}

export function writePostActionLines(sql: SqlStorage, runId: string, appliedAtMs: number, scenario: PostActionScenario): Written {
	const { failureType } = readHealth(sql);
	if (!isSimulatedFailureType(failureType)) return { docs: [], trimmed: [] };
	const docs = buildPostActionLines({ failureType, burst: readBurstNumber(sql), runId, scenario, appliedAtMs });
	for (const doc of docs) writeDocument(sql, doc);
	return { docs, trimmed: trimChaosLogs(sql, MAX_CHAOS_ROWS) };
}

export function observePostActionLines(sql: SqlStorage, appliedAtMs: number): LineCount {
	return countChaosLogsAfter(sql, appliedAtMs);
}
