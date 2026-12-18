export type { AutoTriageView, ChaosResult, ConsoleEvent, ConsoleState, DebugStats, FallbackView, GuardCheck, PhaseView, ProposalView, RunPhase, RunStage, RunStatus, RunView, SearchHit, StageState } from "../../../src/core/console";
export type { ActionDiffPreview, DiffLine } from "../../../src/core/action-diff";
export { compareRuns, type MttrComparison, type PathSummary, type RunMetrics } from "../../../src/core/metrics";
export type { Health, HealthStatus, LogLine, Verdict } from "../../../src/core/chaos";
export { CHAT_MODEL, type ChatEntry, type Grounding } from "../../../src/core/chat";
export type { PendingCommand } from "../../../src/core/command";
export type { Evidence } from "../../../src/core/diagnosis";
export { FAILURE_TYPES, type Document, type FailureType, type Kind } from "../../../src/core/seed";
export {
	CUSTOM_RUNBOOK_PREFIX,
	MAX_CUSTOM_BURST_LINES,
	MAX_CUSTOM_RUNBOOKS,
	MAX_RUNBOOK_BODY,
	MAX_RUNBOOK_TITLE,
	type CustomBurstInput,
	type RunbookInput,
	type TemplatePreview,
} from "../../../src/core/playground";
export type { ActionId } from "../../../src/core/actions";
export type { TargetRequest } from "../../../src/core/target-api";
export { TARGET_HEADERS } from "../../../src/core/target-api";
export { checkPricePayload } from "../../../src/core/invariants";
export { TRAFFIC_INTERVAL_MS, TRAFFIC_MAX_MS, type Probe, type SloStatus, type TrafficTick } from "../../../src/core/slo";
export { isRealFailureType, REAL_FAILURE_TYPES as SHORTCUT_TYPES, type RealFailureType } from "../../../src/core/real-target";
export { isChatCommand } from "../../../src/core/command";
export type { KnownErrorStatus } from "../../../src/core/templates";
export { POISONED_ACTION } from "../../../src/core/fallback";

import type { ActionId } from "../../../src/core/actions";
import type { FailureType } from "../../../src/core/seed";
import type { KnownErrorStatus } from "../../../src/core/templates";

export interface McpConfig {
	url: string;
	serverName: string;
	protocolVersion: string;
	tools: { name: string; description: string }[];
}

export interface KnownError {
	id: string;
	failureType: FailureType | null;
	actionId: ActionId;
	status: KnownErrorStatus;
	verifiedCount: number;
	failedCount: number;
	templates: string[];
	createdAtMs: number;
	updatedAtMs: number;
}
