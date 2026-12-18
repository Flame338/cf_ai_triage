import type { ActionId } from "./actions";
import type { RemediationParams } from "./boundaries";
import type { PostActionScenario, Verdict } from "./chaos";
import type { ChaosResult } from "./console";
import type { Telemetry } from "./diagnosis";
import { isRealFailureType } from "./real-target";
import type { FailureType } from "./seed";

export type TargetSpec = { kind: "simulated"; scenario: PostActionScenario } | { kind: "service" };

export interface Effect {
	runId: string;
	actionId: ActionId;
	appliedAtMs: number;
	fence: number;
}

export type EffectReceipt = { key: string; status: "performed"; observedLines: number } | { key: string; status: "skipped"; reason: string };

export interface Since {
	appliedAtMs: number;
	incidentStartedAtMs: number;
}

export interface LineCount {
	lines: number;
	failing: number;
}

export interface InvariantSummary {
	checked: number;
	failed: number;
	violations: string[];
}

export type Observation =
	| { status: "observed"; window: LineCount; control: LineCount | "closed_system"; invariants?: InvariantSummary }
	| { status: "not_yet"; readyAtMs: number }
	| { status: "unavailable"; reason: string };

export type BreakResult = ChaosResult | { ok: false; unavailable: string };

export interface RemediationTarget {
	readonly kind: TargetSpec["kind"];
	break(failureType: FailureType): Promise<BreakResult>;
	reset(): Promise<void>;
	collectTelemetry(): Promise<Telemetry>;
	perform(effect: Effect): Promise<EffectReceipt>;
	compensate(effect: Effect): Promise<EffectReceipt>;
	observe(since: Since): Promise<Observation>;
}

export function specFor(failureType: FailureType): TargetSpec {
	return isRealFailureType(failureType) ? { kind: "service" } : { kind: "simulated", scenario: "heals" };
}

export function targetSpecOf(params: RemediationParams): TargetSpec {
	return params.target === "service" ? { kind: "service" } : { kind: "simulated", scenario: params.scenario };
}

export function targetFor(failureType: FailureType | null): RemediationParams["target"] {
	return isRealFailureType(failureType) ? "service" : "simulated";
}

export function effectKey({ runId, actionId }: Effect): string {
	return `${runId}/${actionId}`;
}

export function compensationKey(effect: Effect): string {
	return `${effectKey(effect)}/undo`;
}

export interface Judgement {
	verdict: Verdict;
	lines: number;
	failing: number;
	telemetryDetail: string;
	escalation: string;
}

const NO_TELEMETRY = "no telemetry after the fix; a human must check whether it worked";

const POISSON_SIGMAS = 3;
const MIN_POISSON_VARIANCE = 1;

export function failingAllowance(lines: number, control: LineCount | "closed_system"): number {
	if (control === "closed_system") return 0;
	const expected = control.lines === 0 ? 0 : (lines * control.failing) / control.lines;
	const sigma = Math.sqrt(Math.max(expected, MIN_POISSON_VARIANCE));
	return expected + POISSON_SIGMAS * sigma;
}

export function judge(observation: Observation, appliedAtMs: number): Judgement {
	if (observation.status === "not_yet") {
		const detail = `the allowed-lateness window was still open; logs are complete at ${new Date(observation.readyAtMs).toISOString()}`;
		return { verdict: "inconclusive", lines: 0, failing: 0, telemetryDetail: detail, escalation: `${detail}; a human must check whether it worked` };
	}
	if (observation.status === "unavailable") {
		return { verdict: "inconclusive", lines: 0, failing: 0, telemetryDetail: observation.reason, escalation: `${observation.reason}; a human must check whether it worked` };
	}
	const { window, control, invariants } = observation;
	const allowance = failingAllowance(window.lines, control);
	const invFailed = invariants?.failed ?? 0;
	const totalFailing = window.failing + invFailed;
	const verdict: Verdict = window.lines === 0 ? "inconclusive" : window.failing > allowance || invFailed > 0 ? "failed" : "verified";
	const base = `${window.lines} lines logged after the fix at ${new Date(appliedAtMs).toISOString()}, ${window.failing} WARN or ERROR`;
	const versus = control === "closed_system" ? "" : `; control ${control.failing} of ${control.lines} before the incident allows ${Math.floor(allowance)}`;
	const invDetail =
		invariants === undefined
			? ""
			: invariants.failed === 0
				? `; ${invariants.checked}/${invariants.checked} payload invariants satisfied`
				: `; ${invariants.failed}/${invariants.checked} payload invariants violated (${invariants.violations[0] ?? "invalid payload"})`;
	return { verdict, lines: window.lines, failing: totalFailing, telemetryDetail: base + versus + invDetail, escalation: verdict === "inconclusive" ? NO_TELEMETRY : "not needed" };
}
