// The Worker's wire types, imported from its pure core so the console and the API cannot drift apart.
export type { ChaosResult, ConsoleEvent, ConsoleState, DebugStats, GuardCheck, ProposalView, RunStage, RunStatus, RunView, SearchHit, StageState } from "../../../src/core/console";
export type { Health, HealthStatus, LogLine, PostActionScenario, Verdict } from "../../../src/core/chaos";
export type { ChatEntry } from "../../../src/core/chat";
export type { PendingCommand } from "../../../src/core/command";
export type { Evidence } from "../../../src/core/diagnosis";
export type { Document, FailureType, Kind } from "../../../src/core/seed";
export type { ActionId } from "../../../src/core/actions";
export type { KnownErrorStatus } from "../../../src/core/templates";

import type { ActionId } from "../../../src/core/actions";
import type { FailureType } from "../../../src/core/seed";
import type { KnownErrorStatus } from "../../../src/core/templates";

/** One row of GET /api/known-errors (KnownErrorRow in src/remediation/kedb.ts, which names SqlStorage and so stays out of the browser build). */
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
