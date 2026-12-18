import { buildPostActionLines, burstIdPrefix, isSimulatedFailureType, MAX_CHAOS_ROWS, type PostActionScenario } from "../core/chaos";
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
	if (!isSimulatedFailureType(failureType) && failureType !== null) return { docs: [], trimmed: [] };
	const burst = readBurstNumber(sql);
	const docs = isSimulatedFailureType(failureType)
		? buildPostActionLines({ failureType, burst, runId, scenario, appliedAtMs })
		: customPostActionLines(burst, runId, scenario, appliedAtMs);
	for (const doc of docs) writeDocument(sql, doc);
	return { docs, trimmed: trimChaosLogs(sql, MAX_CHAOS_ROWS) };
}

function customPostActionLines(burst: number, runId: string, scenario: PostActionScenario, appliedAtMs: number): Document[] {
	if (scenario === "silent") return [];
	const level = scenario === "persists" ? "ERROR" : "INFO";
	const message = scenario === "persists" ? "custom-service fault persisted" : "custom-service recovered (no error lines)";
	return Array.from({ length: 4 }, (_, i) => {
		const createdAtMs = appliedAtMs + i + 1;
		return {
			id: `${burstIdPrefix(burst)}post-${runId}-${String(i + 1).padStart(2, "0")}`,
			kind: "log",
			failureType: null,
			title: `custom-service ${level}`,
			body: `${new Date(createdAtMs).toISOString()} ${level} ${message}`,
			createdAtMs,
		};
	});
}

export function observePostActionLines(sql: SqlStorage, appliedAtMs: number): LineCount {
	return countChaosLogsAfter(sql, appliedAtMs);
}
