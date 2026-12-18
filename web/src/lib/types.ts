export type { ChaosResult, ConsoleEvent, ConsoleState, DebugStats, GuardCheck, PhaseView, ProposalView, RunPhase, RunStage, RunStatus, RunView, SearchHit, StageState } from "../../../src/core/console";
export type { Health, HealthStatus, LogLine, PostActionScenario, Verdict } from "../../../src/core/chaos";
export type { ChatEntry } from "../../../src/core/chat";
export type { Grounding } from "../../../src/core/chat";
export type { PendingCommand } from "../../../src/core/command";
export type { Evidence } from "../../../src/core/diagnosis";
export type { Document, FailureType, Kind } from "../../../src/core/seed";
export type { ActionId } from "../../../src/core/actions";
export type { TargetRequest } from "../../../src/core/target-api";
export { TARGET_HEADERS } from "../../../src/core/target-api";
export { checkPricePayload } from "../../../src/core/invariants";
export { isRealFailureType, REAL_FAILURE_TYPES } from "../../../src/core/real-target";
export { isChatCommand } from "../../../src/core/command";
export type { KnownErrorStatus } from "../../../src/core/templates";

import type { ActionId } from "../../../src/core/actions";
import { REAL_FAILURE_TYPES } from "../../../src/core/real-target";
import type { FailureType } from "../../../src/core/seed";
import type { KnownErrorStatus } from "../../../src/core/templates";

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

export const FAILURE_TYPES: readonly FailureType[] = ["db_pool_exhaustion", "upstream_502_cascade", "oom_memory_leak"];
export const SHORTCUT_TYPES: readonly FailureType[] = [...FAILURE_TYPES, ...REAL_FAILURE_TYPES];
