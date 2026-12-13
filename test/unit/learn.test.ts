import { describe, expect, it } from "vitest";
import { buildBurst } from "../../src/core/chaos";
import { buildPostmortem, LEARNED_POSTMORTEM_PREFIX } from "../../src/core/learn";
import { templateSet } from "../../src/core/templates";

describe("buildPostmortem", () => {
	it("writes a searchable postmortem marked as generated, with time to resolve and the known error", () => {
		const templates = templateSet(buildBurst("upstream_502_cascade", 1, 1_800_000_000_000).map((d) => d.body));
		const doc = buildPostmortem({
			runId: "run-1",
			failureType: "upstream_502_cascade",
			actionId: "enable_circuit_breaker",
			approvedBy: "oncall",
			openedAtMs: 0,
			resolvedAtMs: 90_000,
			knownErrorId: "ke-run-1",
			templates,
			summary: "Checkout returns 502s.",
			rootCause: "tax-api is down and retries amplify it.",
		});
		expect(doc).toMatchObject({ id: `${LEARNED_POSTMORTEM_PREFIX}run-1`, kind: "postmortem", failureType: "upstream_502_cascade", createdAtMs: 90_000 });
		expect(doc.title).toContain("(generated)");
		expect(doc.body).toContain("has not been reviewed");
		expect(doc.body).toContain("Time to resolve: 1.5 minutes.");
		expect(doc.body).toContain(`Known error ke-run-1: ${templates[0]}`);
		expect(doc.body).toContain("approved by oncall");
	});
});
