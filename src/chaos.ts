import { FAILURE_TYPES, FAILURES, HEALTHY_LINES, Pcg32, type Document, type FailureType } from "./seed";

export const HEALTH_STATUSES = ["HEALTHY", "DEGRADED", "HEALING"] as const;
export type HealthStatus = (typeof HEALTH_STATUSES)[number];

export interface Health {
	status: HealthStatus;
	failureType: FailureType | null;
	/** When the current status began. */
	startedAtMs: number;
}

export const CHAOS_ID_PREFIX = "chaos-";
/** Chaos rows kept in SQLite; every one is re-indexed on each cold start or hibernation wake. */
export const MAX_CHAOS_ROWS = 200;
export const BURST_SIZE = 30;

const BURST_SEQUENCE_BASE = 0xc4a05n;
const LINE_SPACING_MS = 3_000;
/** The first lines of a burst lean toward warnings, as a real incident escalates. */
const EARLY_LINES = 6;
const HEALTHY_LINE_PERCENT = 10;

/**
 * One burst of log lines for a chaos press. The same failure type, burst number and clock give the
 * same lines, so a burst can be replayed; the next burst number gives different values.
 */
export function buildBurst(failureType: FailureType, burst: number, nowMs: number): Document[] {
	const rng = new Pcg32(BigInt(burst), BURST_SEQUENCE_BASE + BigInt(FAILURE_TYPES.indexOf(failureType)));
	const f = FAILURES[failureType];
	const startMs = nowMs - BURST_SIZE * LINE_SPACING_MS;
	const docs: Document[] = [];
	for (let i = 0; i < BURST_SIZE; i++) {
		const createdAtMs = startMs + i * LINE_SPACING_MS + rng.nextBound(LINE_SPACING_MS);
		let service: string, level: string, message: string, lineFailure: FailureType | null;
		if (i >= EARLY_LINES && rng.nextBound(100) < HEALTHY_LINE_PERCENT) {
			[service, message] = rng.pick(HEALTHY_LINES)(rng);
			level = "INFO";
			lineFailure = null;
		} else {
			service = rng.pick(f.services);
			[level, message] = rng.pick(f.logLines)(rng, service);
			for (let retry = 0; i < EARLY_LINES && level === "ERROR" && retry < 32; retry++) {
				[level, message] = rng.pick(f.logLines)(rng, service);
			}
			lineFailure = failureType;
		}
		docs.push({
			id: `${CHAOS_ID_PREFIX}${String(burst).padStart(6, "0")}-${String(i + 1).padStart(2, "0")}`,
			kind: "log",
			failureType: lineFailure,
			title: `${service} ${level}`,
			body: `${new Date(createdAtMs).toISOString()} ${level} ${message}`,
			createdAtMs,
		});
	}
	return docs;
}
