import { burstIdPrefix, MAX_CHAOS_ROWS, type Health } from "../core/chaos";
import { errorLines, isRealFailureType, requestLines } from "../core/real-target";
import type { Document, FailureType } from "../core/seed";
import type { TargetError, TargetRequest } from "../core/target-api";
import { deleteChatMessages } from "../store/chat";
import { deleteChaosLogs, trimChaosLogs, writeDocument } from "../store/documents";
import { ensureOpenIncident, nextBurstNumber, readBurstNumber, readHealth, resolveOpenIncidents, writeHealth } from "../store/state";
import type { Written } from "./simulator";
import { touchedByWrite, type Touched } from "./write-path";

export type Opened = ({ ok: true; burst: number } & Written) | { ok: false; health: Health };

export function touchedByOpened(opened: Opened): Touched {
	return opened.ok ? touchedByWrite(opened) : {};
}

export function touchedByReset(cleared: boolean): Touched {
	if (!cleared) return {};
	return {
		index: "rebuild",
		announce: [],
		events: (state) => [
			{ type: "logs", replace: true, lines: state.logs },
			{ type: "chat", replace: true, messages: [] },
		],
	};
}

export function openIncident(sql: SqlStorage, failureType: FailureType | null, startedAtMs: number, linesOf: (burst: number) => Document[]): Opened {
	const health = readHealth(sql);
	if (health.status !== "HEALTHY") return { ok: false, health };
	const burst = nextBurstNumber(sql);
	const docs = linesOf(burst);
	for (const doc of docs) writeDocument(sql, doc);
	const trimmed = trimChaosLogs(sql, MAX_CHAOS_ROWS);
	const degraded: Health = { status: "DEGRADED", failureType, startedAtMs };
	writeHealth(sql, degraded);
	ensureOpenIncident(sql, degraded);
	return { ok: true, burst, docs, trimmed };
}

export function settleBreak(sql: SqlStorage, burst: number, errors: readonly TargetError[] | null, nowMs: number): Opened {
	const health = readHealth(sql);
	if (health.status === "HEALTHY" || !isRealFailureType(health.failureType) || readBurstNumber(sql) !== burst) return { ok: false, health };
	if (errors === null) {
		resolveOpenIncidents(sql, nowMs);
		writeHealth(sql, { status: "HEALTHY", failureType: null, startedAtMs: nowMs });
		return { ok: true, burst, docs: [], trimmed: [] };
	}
	const docs = errorLines(errors, burstIdPrefix(burst), health.failureType);
	for (const doc of docs) writeDocument(sql, doc);
	return { ok: true, burst, docs, trimmed: trimChaosLogs(sql, MAX_CHAOS_ROWS) };
}

export function recordVerifyRequests(sql: SqlStorage, requests: readonly TargetRequest[]): Written {
	const docs = requestLines(requests, `${burstIdPrefix(readBurstNumber(sql))}verify-`, readHealth(sql).failureType);
	for (const doc of docs) writeDocument(sql, doc);
	return { docs, trimmed: trimChaosLogs(sql, MAX_CHAOS_ROWS) };
}

export function clearIncidents(sql: SqlStorage, fence: number, nowMs: number): boolean {
	if (readBurstNumber(sql) !== fence) return false;
	deleteChaosLogs(sql);
	deleteChatMessages(sql);
	resolveOpenIncidents(sql, nowMs);
	writeHealth(sql, { status: "HEALTHY", failureType: null, startedAtMs: nowMs });
	return true;
}
