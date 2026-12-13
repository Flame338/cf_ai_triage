import { describe, expect, it } from "vitest";
import { buildBurst } from "../src/chaos";
import { buildPostmortem, LEARNED_POSTMORTEM_PREFIX, logSignature, logTemplate } from "../src/learn";
import type { LogLine } from "../src/schema";
import { FAILURE_TYPES, type FailureType } from "../src/seed";

function burst(failureType: FailureType, n: number): LogLine[] {
	return buildBurst(failureType, n, 1_800_000_000_000).map(({ id, failureType: f, title, body, createdAtMs }) => ({ id, failureType: f, title, body, createdAtMs }));
}

describe("log signatures", () => {
	it("masks tokens with digits and hyphenated names, keeping the words that name the code path", () => {
		expect(logTemplate("orders-api: timeout acquiring connection from pool after 12000ms (active=32, idle=0, waiting=187)")).toBe(
			"<*> timeout acquiring connection from pool after <*> <*> <*> <*>",
		);
		expect(logTemplate("kubelet: container search-api in pod search-api-412x terminated, reason OOMKilled, exit code 137")).toBe(
			"kubelet: container <*> in pod <*> terminated, reason OOMKilled, exit code <*>",
		);
		expect(logTemplate("nginx: upstream prematurely closed connection, client: 10.0.3.17")).toBe("nginx: upstream prematurely closed connection, client: <*>");
	});

	it.each(FAILURE_TYPES)("gives two %s bursts with different values the same signature", (failureType) => {
		const a = logSignature(burst(failureType, 1), failureType);
		const b = logSignature(burst(failureType, 2), failureType);
		expect(a.templates.length).toBeGreaterThan(0);
		expect(a.id).toMatch(/^[0-9a-f]{8}$/);
		expect(b.id).toBe(a.id);
	});

	it("tells failure types apart and ignores INFO lines and other failures' lines", () => {
		const ids = new Set(FAILURE_TYPES.map((f) => logSignature(burst(f, 1), f).id));
		expect(ids.size).toBe(FAILURE_TYPES.length);

		const mixed = [...burst("db_pool_exhaustion", 1), ...burst("oom_memory_leak", 2)];
		expect(logSignature(mixed, "db_pool_exhaustion")).toEqual(logSignature(burst("db_pool_exhaustion", 1), "db_pool_exhaustion"));
		expect(logSignature(mixed, "db_pool_exhaustion").templates.some((t) => t.includes("pg_stat_activity"))).toBe(false);
	});
});

describe("buildPostmortem", () => {
	it("writes a searchable postmortem marked as generated, with time to resolve and the signature", () => {
		const signature = logSignature(burst("upstream_502_cascade", 1), "upstream_502_cascade");
		const doc = buildPostmortem({
			runId: "run-1",
			failureType: "upstream_502_cascade",
			actionId: "enable_circuit_breaker",
			approvedBy: "oncall",
			openedAtMs: 0,
			resolvedAtMs: 90_000,
			signature,
			summary: "Checkout returns 502s.",
			rootCause: "tax-api is down and retries amplify it.",
		});
		expect(doc).toMatchObject({ id: `${LEARNED_POSTMORTEM_PREFIX}run-1`, kind: "postmortem", failureType: "upstream_502_cascade", createdAtMs: 90_000 });
		expect(doc.title).toContain("(generated)");
		expect(doc.body).toContain("has not been reviewed");
		expect(doc.body).toContain("Time to resolve: 1.5 minutes.");
		expect(doc.body).toContain(`Log signature ${signature.id}`);
		expect(doc.body).toContain("approved by oncall");
	});
});
