import { FAILURES, HEALTHY_LINES, Pcg32, SIMULATED_FAILURE_TYPES, type Document, type FailureType, type SimulatedFailureType } from "./seed";

export const HEALTH_STATUSES = ["HEALTHY", "DEGRADED", "HEALING"] as const;
export type HealthStatus = (typeof HEALTH_STATUSES)[number];

export interface Health {
	status: HealthStatus;
	failureType: FailureType | null;
	startedAtMs: number;
}

export const VERDICTS = ["verified", "failed", "inconclusive"] as const;
export type Verdict = (typeof VERDICTS)[number];

export const POST_ACTION_SCENARIOS = ["heals", "persists", "silent"] as const;
export type PostActionScenario = (typeof POST_ACTION_SCENARIOS)[number];

export interface LogLine {
	id: string;
	failureType: FailureType | null;
	title: string;
	body: string;
	createdAtMs: number;
}

export const CHAOS_ID_PREFIX = "chaos-";
export const MAX_CHAOS_ROWS = 200;
export const BURST_SIZE = 30;

const BURST_SEQUENCE_BASE = 0xc4a05n;
const POST_ACTION_SEQUENCE_BASE = 0x9057n;
const POST_ACTION_LINES = 6;
const LINE_SPACING_MS = 3_000;
const EARLY_LINES = 6;
const HEALTHY_LINE_PERCENT = 10;

export function burstIdPrefix(burst: number): string {
	return `${CHAOS_ID_PREFIX}${String(burst).padStart(6, "0")}-`;
}

export function isSimulatedFailureType(value: FailureType | null): value is SimulatedFailureType {
	return SIMULATED_FAILURE_TYPES.some((f) => f === value);
}

export function buildBurst(failureType: SimulatedFailureType, burst: number, nowMs: number): Document[] {
	const rng = new Pcg32(BigInt(burst), BURST_SEQUENCE_BASE + BigInt(SIMULATED_FAILURE_TYPES.indexOf(failureType)));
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
			id: `${burstIdPrefix(burst)}${String(i + 1).padStart(2, "0")}`,
			kind: "log",
			failureType: lineFailure,
			title: `${service} ${level}`,
			body: `${new Date(createdAtMs).toISOString()} ${level} ${message}`,
			createdAtMs,
		});
	}
	return docs;
}

export interface PostActionRequest {
	failureType: SimulatedFailureType;
	burst: number;
	runId: string;
	scenario: PostActionScenario;
	appliedAtMs: number;
}

export function buildPostActionLines({ failureType, burst, runId, scenario, appliedAtMs }: PostActionRequest): Document[] {
	if (scenario === "silent") return [];
	const rng = new Pcg32(BigInt(burst), POST_ACTION_SEQUENCE_BASE + BigInt(SIMULATED_FAILURE_TYPES.indexOf(failureType)));
	const f = FAILURES[failureType];
	const docs: Document[] = [];
	for (let i = 0; i < POST_ACTION_LINES; i++) {
		const createdAtMs = appliedAtMs + i + 1;
		let service: string, level: string, message: string;
		if (scenario === "heals") {
			[service, message] = rng.pick(HEALTHY_LINES)(rng);
			level = "INFO";
		} else {
			service = rng.pick(f.services);
			do [level, message] = rng.pick(f.logLines)(rng, service);
			while (level === "INFO");
		}
		docs.push({
			id: `${burstIdPrefix(burst)}post-${runId}-${String(i + 1).padStart(2, "0")}`,
			kind: "log",
			failureType: scenario === "heals" ? null : failureType,
			title: `${service} ${level}`,
			body: `${new Date(createdAtMs).toISOString()} ${level} ${message}`,
			createdAtMs,
		});
	}
	return docs;
}
