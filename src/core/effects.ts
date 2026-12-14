import type { ActionId } from "./actions";
import { isRecord, type RemediationParams } from "./boundaries";
import type { PostActionScenario, Verdict } from "./chaos";
import type { Telemetry } from "./diagnosis";

export type TargetSpec = { kind: "simulated"; scenario: PostActionScenario } | { kind: "cloudflare" };
export type TargetKind = TargetSpec["kind"];

export interface Effect {
	runId: string;
	actionId: ActionId;
	appliedAtMs: number;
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

export type Observation =
	| { status: "observed"; window: LineCount; control: LineCount | "closed_system" }
	| { status: "not_yet"; readyAtMs: number }
	| { status: "unavailable"; reason: string };

export interface RemediationTarget {
	readonly kind: TargetKind;
	collectTelemetry(): Promise<Telemetry>;
	perform(effect: Effect): Promise<EffectReceipt>;
	observe(since: Since): Promise<Observation>;
}

/** Visitor runs always get the simulator; only an operator run, started with account credentials, can reach the real target. */
export function targetSpecOf(params: RemediationParams, toggle: TargetKind = "simulated"): TargetSpec {
	return toggle === "cloudflare" && params.operator ? { kind: "cloudflare" } : { kind: "simulated", scenario: params.scenario };
}

export function decodeTargetToggle(value: unknown): TargetKind {
	return value === "cloudflare" ? "cloudflare" : "simulated";
}

export function effectKey({ runId, actionId }: Effect): string {
	return `${runId}/${actionId}`;
}

export function decodeEffectReceipt(value: unknown): EffectReceipt | null {
	if (!isRecord(value) || typeof value.key !== "string") return null;
	if (value.status === "performed" && typeof value.observedLines === "number") return { key: value.key, status: "performed", observedLines: value.observedLines };
	if (value.status === "skipped" && typeof value.reason === "string") return { key: value.key, status: "skipped", reason: value.reason };
	return null;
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
	const { window, control } = observation;
	const allowance = failingAllowance(window.lines, control);
	const verdict: Verdict = window.lines === 0 ? "inconclusive" : window.failing > allowance ? "failed" : "verified";
	const base = `${window.lines} lines logged after the fix at ${new Date(appliedAtMs).toISOString()}, ${window.failing} WARN or ERROR`;
	const versus = control === "closed_system" ? "" : `; control ${control.failing} of ${control.lines} before the incident allows ${Math.floor(allowance)}`;
	return { verdict, lines: window.lines, failing: window.failing, telemetryDetail: base + versus, escalation: verdict === "inconclusive" ? NO_TELEMETRY : "not needed" };
}
