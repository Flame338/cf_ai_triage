import { describe, expect, expectTypeOf, it } from "vitest";
import { ACTION_IDS, ACTIONS, type ActionId } from "../../src/core/actions";
import type { Health } from "../../src/core/chaos";
import { CHECK_NAMES, decideApproval, DISRUPTION_BUDGET, type ApprovalContext } from "../../src/core/policy";
import { FAILURE_TYPES, type FailureType } from "../../src/core/seed";

function degraded(failureType: FailureType): Health {
	return { status: "DEGRADED", failureType, startedAtMs: 0 };
}

function context(overrides: Partial<ApprovalContext> = {}): ApprovalContext {
	return { outcome: "proposed", health: degraded("upstream_502_cascade"), appliedInIncident: 0, disruptionBudget: DISRUPTION_BUDGET, killSwitch: false, ...overrides };
}

function matching(action: ActionId): Health {
	const ft = ACTIONS[action].failureType;
	return degraded(Array.isArray(ft) ? ft[0] : (ft ?? "oom_memory_leak"));
}

describe("decideApproval", () => {
	it("runs a reversible, component-scoped action on its own when every precondition holds", () => {
		const decision = decideApproval("enable_circuit_breaker", context());
		expect(decision.verdict).toBe("auto");
		expect(decision.reason).toBe("every check passed");
		expect(decision.checks.every((c) => c.passed)).toBe(true);
	});

	it("reports every check, in a fixed order, with a reason", () => {
		for (const action of [...ACTION_IDS, null]) {
			const { checks } = decideApproval(action, context({ outcome: action === null ? "needs_human" : "proposed" }));
			expect(checks.map((c) => c.name)).toEqual(CHECK_NAMES);
			for (const c of checks) expect(c.reason.length).toBeGreaterThan(0);
		}
	});

	it("requires approval for an irreversible action", () => {
		const decision = decideApproval("terminate_idle_transactions", context({ health: degraded("db_pool_exhaustion") }));
		expect(decision.verdict).toBe("require_approval");
		expect(decision.checks.find((c) => c.name === "reversible")).toMatchObject({ passed: false, onFail: "require_approval" });
		expect(decision.reason).toContain("cannot be undone");
	});

	it("requires approval organically for purge_price_cache with the kill switch off", () => {
		const decision = decideApproval("purge_price_cache", context({ health: degraded("corrupted_price_cache"), killSwitch: false }));
		expect(decision.verdict).toBe("require_approval");
		expect(decision.checks.find((c) => c.name === "reversible")).toMatchObject({ passed: false, onFail: "require_approval" });
		expect(decision.checks.find((c) => c.name === "kill_switch")?.passed).toBe(true);
		expect(decision.checks.find((c) => c.name === "scope")?.passed).toBe(true);
	});

	it("auto-applies enable_discounts_circuit_breaker for upstream_discounts_outage and denies rollback_config", () => {
		const allow = decideApproval("enable_discounts_circuit_breaker", context({ health: degraded("upstream_discounts_outage"), killSwitch: false }));
		expect(allow.verdict).toBe("auto");
		const deny = decideApproval("rollback_config", context({ health: degraded("upstream_discounts_outage"), killSwitch: false }));
		expect(deny.verdict).toBe("deny");
		expect(deny.checks.find((c) => c.name === "failure_type_match")?.passed).toBe(false);
	});

	it("auto-applies rollback_config for silent_pricing_bug while still denying unrelated actions", () => {
		const allow = decideApproval("rollback_config", context({ health: degraded("silent_pricing_bug"), killSwitch: false }));
		expect(allow.verdict).toBe("auto");
		const denyBreaker = decideApproval("enable_discounts_circuit_breaker", context({ health: degraded("silent_pricing_bug"), killSwitch: false }));
		expect(denyBreaker.verdict).toBe("deny");
		const denyPurge = decideApproval("purge_price_cache", context({ health: degraded("silent_pricing_bug"), killSwitch: false }));
		expect(denyPurge.verdict).toBe("deny");
	});

	it.each(FAILURE_TYPES)("requires approval for a service-wide action during %s", (failureType) => {
		const decision = decideApproval("rollback_last_deploy", context({ health: degraded(failureType) }));
		expect(decision.verdict).toBe("require_approval");
		expect(decision.reason).toContain("whole service");
	});

	it("never runs an irreversible or service-wide action on its own, whatever the rest of the context", () => {
		const risky = ACTION_IDS.filter((a) => !ACTIONS[a].reversible || ACTIONS[a].scope === "service");
		expect(risky.length).toBeGreaterThan(0);
		for (const action of risky) {
			for (const failureType of FAILURE_TYPES) {
				for (const killSwitch of [false, true]) {
					for (const appliedInIncident of [0, DISRUPTION_BUDGET]) {
						const { verdict } = decideApproval(action, context({ health: degraded(failureType), killSwitch, appliedInIncident }));
						expect(verdict).not.toBe("auto");
					}
				}
			}
		}
	});

	it.each(ACTION_IDS)("the kill switch makes %s require approval", (action) => {
		const decision = decideApproval(action, context({ health: matching(action), killSwitch: true }));
		expect(decision.verdict).toBe("require_approval");
		expect(decision.checks.find((c) => c.name === "kill_switch")?.passed).toBe(false);
	});

	it("denies when the diagnosis asked for a human", () => {
		const decision = decideApproval(null, context({ outcome: "needs_human" }));
		expect(decision.verdict).toBe("deny");
		expect(decision.actionId).toBeNull();
		expect(decision.reason).toContain("needs_human");
	});

	it("denies an action whose failure type does not match health", () => {
		const decision = decideApproval("terminate_idle_transactions", context({ health: degraded("oom_memory_leak") }));
		expect(decision.verdict).toBe("deny");
		expect(decision.reason).toBe("terminate_idle_transactions treats db_pool_exhaustion; health reports oom_memory_leak");
	});

	it("denies every action, including the generic rollback, when health is HEALTHY", () => {
		for (const action of ACTION_IDS) {
			expect(decideApproval(action, context({ health: { status: "HEALTHY", failureType: null, startedAtMs: 0 } })).verdict).toBe("deny");
		}
	});

	it("denies once the incident's disruption budget is spent, ahead of any approval reason", () => {
		expect(decideApproval("cap_retries", context({ appliedInIncident: DISRUPTION_BUDGET - 1 })).verdict).toBe("auto");
		const spent = decideApproval("rollback_last_deploy", context({ appliedInIncident: DISRUPTION_BUDGET, killSwitch: true }));
		expect(spent.verdict).toBe("deny");
		expect(spent.reason).toContain("budget is spent");
		expect(spent.reason).not.toContain("kill switch");
	});

	it("takes no model confidence", () => {
		expectTypeOf<ApprovalContext>().not.toHaveProperty("confidence");
		expect(decideApproval("cap_retries", context()).verdict).toBe("auto");
	});
});
