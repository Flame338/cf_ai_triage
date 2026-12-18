import { ACTIONS, actionTreats, type ActionId } from "./actions";
import type { Health } from "./chaos";
import type { DiagnoseOutcome } from "./diagnosis";

export type Verdict = "auto" | "require_approval" | "deny";

export const CHECK_NAMES = ["outcome_proposed", "failure_type_match", "disruption_budget", "reversible", "scope", "kill_switch"] as const;
export type CheckName = (typeof CHECK_NAMES)[number];

export interface PolicyCheck {
	name: CheckName;
	passed: boolean;
	onFail: Exclude<Verdict, "auto">;
	reason: string;
}

export interface ApprovalDecision {
	verdict: Verdict;
	actionId: ActionId | null;
	reason: string;
	checks: PolicyCheck[];
}

export interface ApprovalContext {
	outcome: DiagnoseOutcome["status"];
	health: Health;
	appliedInIncident: number;
	disruptionBudget: number;
	killSwitch: boolean;
}

export const DISRUPTION_BUDGET = 2;

export function decideApproval(action: ActionId | null, context: ApprovalContext): ApprovalDecision {
	const spec = action === null ? null : ACTIONS[action];
	const { health } = context;
	const checks: PolicyCheck[] = [];
	const check = (name: CheckName, passed: boolean, onFail: PolicyCheck["onFail"], reason: string) => checks.push({ name, passed, onFail, reason });

	check(
		"outcome_proposed",
		context.outcome === "proposed" && action !== null,
		"deny",
		context.outcome === "proposed" && action !== null ? `the diagnosis proposed ${action}` : "the diagnosis is needs_human, so there is no action to run",
	);

	if (spec === null) {
		check("failure_type_match", false, "deny", "no action to match against the failure");
	} else if (health.status === "HEALTHY") {
		check("failure_type_match", false, "deny", "health is HEALTHY, so there is no failure to treat");
	} else if (spec.failureType === null) {
		check("failure_type_match", true, "deny", `${action} applies to any failure, and health is ${health.status} with ${health.failureType ?? "an unknown failure"}`);
	} else {
		const matches = actionTreats(spec, health.failureType);
		const treated = Array.isArray(spec.failureType) ? spec.failureType.join(" or ") : spec.failureType;
		check("failure_type_match", matches, "deny", `${action} treats ${treated}; health reports ${health.failureType ?? "no failure type"}`);
	}

	const left = context.disruptionBudget - context.appliedInIncident;
	check(
		"disruption_budget",
		left > 0,
		"deny",
		`${context.appliedInIncident} of ${context.disruptionBudget} remediations already applied to this incident${left > 0 ? "" : "; the budget is spent"}`,
	);

	if (spec === null) {
		check("reversible", false, "require_approval", "no action, so reversibility is unknown");
		check("scope", false, "require_approval", "no action, so its scope is unknown");
	} else {
		check("reversible", spec.reversible, "require_approval", spec.reversible ? `${action} can be undone` : `${action} cannot be undone`);
		check("scope", spec.scope !== "service", "require_approval", spec.scope === "service" ? `${action} affects the whole service` : `${action} affects one component`);
	}

	check("kill_switch", !context.killSwitch, "require_approval", context.killSwitch ? "the kill switch is on, so every action needs a human" : "the kill switch is off");

	return { verdict: verdictOf(checks), actionId: action, reason: summarize(checks), checks };
}

function verdictOf(checks: PolicyCheck[]): Verdict {
	const failed = checks.filter((c) => !c.passed);
	if (failed.some((c) => c.onFail === "deny")) return "deny";
	if (failed.length > 0) return "require_approval";
	return "auto";
}

function summarize(checks: PolicyCheck[]): string {
	const failed = checks.filter((c) => !c.passed);
	const deciding = failed.some((c) => c.onFail === "deny") ? failed.filter((c) => c.onFail === "deny") : failed;
	return deciding.length === 0 ? "every check passed" : deciding.map((c) => c.reason).join("; ");
}
