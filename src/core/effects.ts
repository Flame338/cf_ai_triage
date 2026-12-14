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

/** The watermark an observation starts from, and when the incident began, so a target can read a control period before it. */
export interface Since {
	appliedAtMs: number;
	incidentStartedAtMs: number;
}

export interface LineCount {
	lines: number;
	failing: number;
}

/**
 * What a target saw after a fix. `control` is the same count over a period before the incident;
 * null means the target is a closed system whose healthy state logs no WARN or ERROR at all.
 */
export type Observation =
	| { status: "observed"; window: LineCount; control: LineCount | null }
	| { status: "not_yet"; readyAtMs: number }
	| { status: "unavailable"; reason: string };

export interface RemediationTarget {
	readonly kind: TargetKind;
	collectTelemetry(): Promise<Telemetry>;
	perform(effect: Effect): Promise<EffectReceipt>;
	/** Returns not_yet while the allowed-lateness window past `since.appliedAtMs` is still open. */
	observe(since: Since): Promise<Observation>;
}

export function targetSpecOf(params: RemediationParams, toggle: TargetKind = "simulated"): TargetSpec {
	return toggle === "cloudflare" ? { kind: "cloudflare" } : { kind: "simulated", scenario: params.scenario };
}

/** Reads the REMEDIATION_TARGET toggle. Anything but the exact word "cloudflare" keeps the simulator. */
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

/**
 * The most WARN or ERROR lines the window may hold and still count as healed: the control rate scaled to the
 * window, plus three standard deviations of a Poisson count, so a real system's background noise does not fail a fix.
 * With no control the allowance is zero.
 */
export function failingAllowance(lines: number, control: LineCount | null): number {
	if (control === null) return 0;
	const expected = control.lines === 0 ? 0 : (lines * control.failing) / control.lines;
	return expected + 3 * Math.sqrt(Math.max(expected, 1));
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
	const versus = control === null ? "" : `; control ${control.failing} of ${control.lines} before the incident allows ${Math.floor(allowance)}`;
	return { verdict, lines: window.lines, failing: window.failing, telemetryDetail: base + versus, escalation: verdict === "inconclusive" ? NO_TELEMETRY : "not needed" };
}
