import type { Verdict } from "#lib/types.ts";
import { VERDICT_TEXT } from "./util.ts";

const rec = (value: unknown): Record<string, unknown> | null => (typeof value === "object" && value !== null ? Object.fromEntries(Object.entries(value)) : null);
const str = (value: unknown): string | null => (typeof value === "string" ? value : null);
const isVerdict = (value: unknown): value is Verdict => value === "verified" || value === "failed" || value === "inconclusive";

const DEMOTED = " The known error that proposed this fix was demoted, so the next run takes the slow path.";
const DEMOTED_NOW = " The known error that proposed this fix was demoted.";
const VERIFIED_AGAIN = "Fix verified: no warnings or errors after the fix. The known error that proposed it counts one more verified fix; its postmortem stays as it was.";

export function outcomeText(output: unknown, error: string | null, fromKnownError = false): string | null {
	if (error) return `Errored: ${error}`;
	const out = rec(output);
	if (!out) return null;
	if (out.status === "no_incident") return "No incident: the system was healthy when the run started.";
	if (out.status !== "diagnosed") return null;
	const fallback = rec(rec(out.fallback)?.attempt);
	if (fallback) {
		const second = rec(fallback.verification);
		if (second && isVerdict(second.verdict)) return `Fallback: ${VERDICT_TEXT[second.verdict]}`;
		const decision = rec(fallback.decision);
		if (str(decision?.verdict) === "deny") return `Fallback escalated to a human: ${str(decision?.reason) ?? "the policy denied the slow path's action"}.`;
		const approval = str(rec(fallback.approval)?.status);
		if (approval && approval !== "not_needed") return `Fallback approval ${approval}; no second fix.`;
		const applied = rec(fallback.applied);
		if (applied) return `Fallback apply ${str(applied.status) ?? "finished"}${str(applied.reason) ? `: ${str(applied.reason)}` : ""}.`;
	}
	const plan = rec(rec(out.fallback)?.plan);
	if (str(plan?.kind) === "escalate") return `${VERDICT_TEXT.failed}${DEMOTED_NOW} No fallback: ${str(plan?.reason) ?? "the disruption budget is spent"}.`;
	const verification = rec(out.verification);
	if (verification) {
		if (!isVerdict(verification.verdict)) return `Verification ${str(verification.verdict) ?? "finished"}.`;
		if (!fromKnownError) return VERDICT_TEXT[verification.verdict];
		if (verification.verdict === "failed") return VERDICT_TEXT.failed + DEMOTED;
		return verification.verdict === "verified" ? VERIFIED_AGAIN : VERDICT_TEXT[verification.verdict];
	}
	const applied = rec(out.applied);
	if (applied) {
		const reason = str(applied.reason);
		return `Apply ${str(applied.status) ?? "finished"}${reason ? `: ${reason}` : ""}.`;
	}
	const approval = rec(out.approval);
	const approvalStatus = str(approval?.status);
	if (approvalStatus && approvalStatus !== "not_needed") return `Approval ${approvalStatus}; no action taken.`;
	const decision = rec(out.decision);
	return decision ? `Decision ${str(decision.verdict) ?? "made"}: ${str(decision.reason) ?? ""}` : null;
}
