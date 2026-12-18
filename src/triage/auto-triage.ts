import type { AutoTriageView } from "../core/console";
import { decideAutoTriage, type AutoTriageDecision } from "../core/slo";
import { insertSandboxRun, selectNewestRunStart } from "../store/audit";
import { claimAutoRun, confirmAutoRun, readAutoTriage, readBurstNumber, readHealth, readKillSwitch, releaseAutoRun, writeAutoTriage } from "../store/state";
import { runEvent, type Touched, type WritePath } from "./write-path";

/**
 * Every auto-triage write, each one transaction: `set` flips the toggle; `claim` decides against live state whether a firing
 * alert starts a run and claims the open incident so two consoles cannot both start one; `confirm` records the run the claim
 * started and tells every console, which did not press Remediate and so is not polling for it; `release` gives a claim back
 * when its run could not start.
 */
export type AutoTriageCommand =
	| { type: "set"; enabled: boolean }
	| { type: "claim"; firing: boolean }
	| { type: "confirm"; burst: number; runId: string }
	| { type: "release"; burst: number };

export interface AutoTriageReply {
	view: AutoTriageView;
	/** Only a claim decides. */
	decision: AutoTriageDecision | null;
}

function autoTriageView(sql: SqlStorage): AutoTriageView {
	const { enabled, lastRun } = readAutoTriage(sql);
	return { enabled, lastRun };
}

/** The operator controls a console shows: the kill switch, and auto-triage. */
export function controlsView(sql: SqlStorage): { killSwitch: boolean; autoTriage: AutoTriageView } {
	return { killSwitch: readKillSwitch(sql), autoTriage: autoTriageView(sql) };
}

function apply(sql: SqlStorage, command: AutoTriageCommand, nowMs: number): AutoTriageDecision | null {
	switch (command.type) {
		case "set":
			writeAutoTriage(sql, command.enabled);
			return null;
		case "claim": {
			const auto = readAutoTriage(sql);
			const decision = decideAutoTriage({
				enabled: auto.enabled,
				firing: command.firing,
				health: readHealth(sql),
				burst: readBurstNumber(sql),
				claimedBurst: auto.claimedBurst,
				newestRunAtMs: selectNewestRunStart(sql),
			});
			if (decision.start) claimAutoRun(sql, decision.burst, nowMs);
			return decision;
		}
		case "confirm":
			insertSandboxRun(sql, command.runId, nowMs);
			confirmAutoRun(sql, command.burst, command.runId);
			return null;
		case "release":
			releaseAutoRun(sql, command.burst);
			return null;
	}
}

function touched(command: AutoTriageCommand, view: AutoTriageView): Touched {
	if (command.type === "set") return { events: [{ type: "autoTriage", autoTriage: view }] };
	if (command.type === "confirm") return { events: [runEvent(command.runId), { type: "autoTriage", autoTriage: view }] };
	return {};
}

export function runAutoTriage(writes: WritePath, command: AutoTriageCommand, nowMs: number): AutoTriageReply {
	return writes.mutate(
		(sql) => {
			const decision = apply(sql, command, nowMs);
			return { view: autoTriageView(sql), decision };
		},
		({ view }) => touched(command, view),
	);
}
