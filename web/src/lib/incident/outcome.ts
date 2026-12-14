import type { Verdict } from "#lib/types.ts";
import { VERDICT_TEXT } from "./util.ts";

const rec = (value: unknown): Record<string, unknown> | null => (typeof value === "object" && value !== null ? Object.fromEntries(Object.entries(value)) : null);
const str = (value: unknown): string | null => (typeof value === "string" ? value : null);
const isVerdict = (value: unknown): value is Verdict => value === "verified" || value === "failed" || value === "inconclusive";

const DEMOTED = " The known error that proposed this fix was demoted, so the next run takes the slow path.";

export function outcomeText(output: unknown, error: string | null, fromKnownError = false): string | null {
	if (error) return `Errored: ${error}`;
	const out = rec(output);
	if (!out) return null;
	if (out.status === "no_incident") return "No incident: the system was healthy when the run started.";
	if (out.status !== "diagnosed") return null;
	const verification = rec(out.verification);
	if (verification) {
		if (!isVerdict(verification.verdict)) return `Verification ${str(verification.verdict) ?? "finished"}.`;
		return verification.verdict === "failed" && fromKnownError ? VERDICT_TEXT.failed + DEMOTED : VERDICT_TEXT[verification.verdict];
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
