import { describe, expect, it } from "vitest";
import { decodeApprovalAnswer, decodeChatRequest, decodeProposalView } from "../../src/core/boundaries";
import type { Health } from "../../src/core/chaos";
import { summarizeTelemetry } from "../../src/core/diagnosis";
import { buildPostmortem } from "../../src/core/learn";
import { decideApproval } from "../../src/core/policy";
import { buildSeed, SIMULATED_FAILURE_TYPES } from "../../src/core/seed";
import { matchTemplates, overlap } from "../../src/core/templates";

function fingerprint(value: unknown): string {
	let h = 0x811c9dc5;
	for (const ch of JSON.stringify(value)) h = Math.imul(h ^ ch.charCodeAt(0), 0x01000193) >>> 0;
	return h.toString(16);
}

describe("seed corpus", () => {
	const docs = buildSeed();

	it("holds 8 runbooks, 20 postmortems and 250 logs", () => {
		const count = (kind: string) => docs.filter((d) => d.kind === kind).length;
		expect([count("runbook"), count("postmortem"), count("log")]).toEqual([8, 20, 250]);
	});

	it("numbers postmortems from pm-001 and rotates their failure types", () => {
		const pms = docs.filter((d) => d.kind === "postmortem");
		expect(pms[0].id).toBe("pm-001");
		expect(pms.at(-1)?.id).toBe("pm-020");
		expect(pms.slice(0, 3).map((d) => d.failureType)).toEqual([...SIMULATED_FAILURE_TYPES]);
		for (const d of pms) expect(d.title).toMatch(/^\d{4}-\d{2}-\d{2} /);
	});

	it("is byte-for-byte stable", () => {
		expect(fingerprint(docs)).toBe("146a73f7");
	});
});

describe("matchTemplates", () => {
	const known = [{ id: "ke-1", templates: ["a", "b", "c", "d", "e"] }];

	it("scores an empty side as no overlap", () => {
		expect(overlap([], ["a"])).toEqual({ jaccard: 0, containment: 0 });
		expect(overlap(["a"], [])).toEqual({ jaccard: 0, containment: 0 });
	});

	it("matches at exactly the threshold", () => {
		expect(matchTemplates(["a", "b"], known, { jaccard: 0.4, containment: 1 })).toMatchObject({ hit: true, entry: { id: "ke-1" } });
		expect(matchTemplates(["a", "b"], known, { jaccard: 0.41, containment: 1 })).toMatchObject({ hit: false });
		expect(matchTemplates(["a", "b"], known, { jaccard: 0.4, containment: 1.01 })).toMatchObject({ hit: false });
	});

	it("explains a miss and names the best candidate", () => {
		expect(matchTemplates(["z"], [])).toEqual({ hit: false, reason: "the KEDB has no active entries", best: null });
		expect(matchTemplates(["z"], known)).toEqual({ hit: false, reason: "no active entry is similar enough", best: { id: "ke-1", overlap: { jaccard: 0, containment: 0 } } });
	});

	it("ranks by jaccard, then containment", () => {
		const entries = [
			{ id: "loose", templates: ["a", "x", "y", "z"] },
			{ id: "tight", templates: ["a", "b"] },
		];
		expect(matchTemplates(["a", "b"], entries, { jaccard: 0, containment: 0 })).toMatchObject({ hit: true, entry: { id: "tight" } });
	});
});

describe("decideApproval without an action", () => {
	const health: Health = { status: "DEGRADED", failureType: "oom_memory_leak", startedAtMs: 0 };
	const decision = decideApproval(null, { outcome: "needs_human", health, appliedInIncident: 0, disruptionBudget: 2, killSwitch: false });

	it("denies, and fails every check that needs an action", () => {
		expect(decision.verdict).toBe("deny");
		expect(decision.checks.map((c) => [c.name, c.passed])).toEqual([
			["outcome_proposed", false],
			["failure_type_match", false],
			["disruption_budget", true],
			["reversible", false],
			["scope", false],
			["kill_switch", true],
		]);
		expect(decision.reason).toBe("the diagnosis is needs_human, so there is no action to run; no action to match against the failure");
	});

	it("still fails outcome_proposed when a proposal names no action", () => {
		const proposed = decideApproval(null, { outcome: "proposed", health, appliedInIncident: 0, disruptionBudget: 2, killSwitch: false });
		expect(proposed.checks[0]).toMatchObject({ name: "outcome_proposed", passed: false });
	});
});

describe("summarizeTelemetry", () => {
	const line = (i: number, service: string, level: string) => ({ id: `l${i}`, failureType: null, title: `${service} ${level}`, body: `2026-01-01T00:00:00.000Z ${level} msg ${i}`, createdAtMs: i });

	it("counts levels and non-INFO lines per service, busiest first", () => {
		const lines = [line(1, "api", "ERROR"), line(2, "db", "WARN"), line(3, "db", "ERROR"), line(4, "api", "INFO"), line(5, "cache", "WARN"), line(6, "db", "WARN")];
		const t = summarizeTelemetry({ status: "DEGRADED", failureType: null, startedAtMs: 0 }, lines);
		expect(t.levels).toEqual({ ERROR: 2, WARN: 3, INFO: 1 });
		expect(t.services).toEqual(["db", "api", "cache"]);
		expect(t.samples[0]).toBe("msg 6");
	});

	it("keeps at most 12 samples, newest first", () => {
		const lines = Array.from({ length: 15 }, (_, i) => line(i, "api", "ERROR"));
		const t = summarizeTelemetry({ status: "DEGRADED", failureType: null, startedAtMs: 0 }, lines);
		expect(t.samples).toHaveLength(12);
		expect(t.samples[0]).toBe("msg 14");
	});
});

describe("buildPostmortem title", () => {
	const facts = { runId: "r", actionId: "cap_retries" as const, approvedBy: "policy", openedAtMs: 0, resolvedAtMs: Date.UTC(2026, 2, 4, 12), knownErrorId: "ke", templates: [], summary: "s", rootCause: "c" };

	it("dates it and names the failure, or says it is unknown", () => {
		expect(buildPostmortem({ ...facts, failureType: null }).title).toBe("2026-03-04 unknown failure: resolved by cap_retries (generated)");
		expect(buildPostmortem({ ...facts, failureType: "oom_memory_leak" }).title).toMatch(/^2026-03-04 (?!unknown failure)/);
	});
});

describe("decodeProposalView rejection branches", () => {
	const proposed = { status: "proposed", actionId: "cap_retries", summary: "s", rootCause: "r", rationale: "w", confidence: 0.5, attempts: 1 };
	const llama = { source: "llama", query: "q", evidence: [], outcome: proposed };
	const kedb = { source: "kedb", knownErrorId: "ke-1", actionId: "cap_retries", overlap: { jaccard: 1, containment: 1 } };
	const err = (value: unknown) => {
		const res = decodeProposalView(value);
		return res.ok ? null : res.error;
	};

	it("names the field that failed", () => {
		expect(err({ ...kedb, knownErrorId: "" })).toBe("knownErrorId must be a non-empty string");
		expect(err({ ...kedb, overlap: { containment: 1 } })).toBe("overlap must hold numeric jaccard and containment");
		expect(err({ ...llama, outcome: { ...proposed, attempts: "1" } })).toBe("outcome must hold a numeric attempts");
		expect(err({ ...llama, outcome: { status: "needs_human", reason: "x", attempts: 1 } })).toBe("needs_human outcome must hold a reason string and an errors array of strings");
		expect(err({ ...llama, outcome: { ...proposed, status: "maybe" } })).toBe('outcome.status must be "proposed" or "needs_human", got "maybe"');
		expect(err({ ...llama, outcome: { ...proposed, summary: 1 } })).toBe("summary, rootCause and rationale must be strings");
	});

	it("accepts confidence at 0 and 1 and rejects just outside", () => {
		for (const ok of [0, 1]) expect(err({ ...llama, outcome: { ...proposed, confidence: ok } })).toBeNull();
		for (const bad of [-0.01, 1.01]) expect(err({ ...llama, outcome: { ...proposed, confidence: bad } })).toMatch(/^confidence must be/);
	});
});

describe("approver length", () => {
	it("allows exactly 64 characters for chat and approval", () => {
		expect(decodeChatRequest({ message: "hi", approver: "a".repeat(64) }).ok).toBe(true);
		expect(decodeApprovalAnswer({ approved: true, by: "a".repeat(64) }).ok).toBe(true);
	});
});
