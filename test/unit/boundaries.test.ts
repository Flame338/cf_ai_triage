import { describe, expect, it } from "vitest";
import { decodeProposalView, isRecord, parseAiJson, parseSearchQuery } from "../../src/core/boundaries";

describe("boundary parsers", () => {
	it("parses valid search query parameters into typed values", () => {
		const res = parseSearchQuery(new URLSearchParams("q=  pgbouncer  &limit=7&kind=runbook"));
		expect(res).toEqual({
			ok: true,
			value: { query: "pgbouncer", limit: 7, kind: "runbook" },
		});
	});

	it("decodes fenced JSON from Workers AI responses", () => {
		const res = parseAiJson('```json\n{"severity":"high"}\n```', (value) => {
			if (!isRecord(value) || typeof value.severity !== "string") {
				return { ok: false, error: "missing severity" };
			}
			return { ok: true, value: { severity: value.severity } };
		});
		expect(res).toEqual({ ok: true, value: { severity: "high" } });
	});

	it("rejects malformed JSON at the AI boundary", () => {
		const res = parseAiJson("{not-json", () => ({ ok: true, value: null }));
		expect(res.ok).toBe(false);
	});

	describe("decodeProposalView", () => {
		const kedb = { source: "kedb", knownErrorId: "ke-1", actionId: "cap_retries", overlap: { jaccard: 0.5, containment: 1 } };
		const proposed = { actionId: "rollback_last_deploy", summary: "s", rootCause: "r", rationale: "why", confidence: 0.82, status: "proposed", attempts: 1 };
		const llama = { source: "llama", query: "q", evidence: ["rb-001", "pm-002"], outcome: proposed };
		const needsHuman = { source: "llama", query: "", evidence: [], outcome: { status: "needs_human", reason: "no valid diagnosis", errors: ["bad json"], attempts: 2 } };

		it("accepts the KEDB, proposed and needs_human arms", () => {
			for (const view of [kedb, llama, { ...llama, neurons: 142 }, needsHuman]) expect(decodeProposalView(JSON.parse(JSON.stringify(view)))).toEqual({ ok: true, value: view });
			expect(decodeProposalView({ ...llama, neurons: -1 })).toEqual({ ok: true, value: llama });
		});

		it("rejects an unknown action id, a confidence out of range, and a missing field", () => {
			expect(decodeProposalView({ ...kedb, actionId: "reboot_everything" }).ok).toBe(false);
			expect(decodeProposalView({ ...llama, outcome: { ...proposed, actionId: "reboot_everything" } }).ok).toBe(false);
			expect(decodeProposalView({ ...llama, outcome: { ...proposed, confidence: 1.5 } }).ok).toBe(false);
			expect(decodeProposalView({ ...llama, outcome: { ...proposed, rationale: undefined } }).ok).toBe(false);
			expect(decodeProposalView({ ...llama, evidence: undefined }).ok).toBe(false);
			expect(decodeProposalView({ ...kedb, overlap: { jaccard: 1 } }).ok).toBe(false);
			expect(decodeProposalView({ ...needsHuman, outcome: { status: "needs_human", attempts: 1 } }).ok).toBe(false);
			expect(decodeProposalView({ source: "other" }).ok).toBe(false);
			expect(decodeProposalView("nope").ok).toBe(false);
		});
	});
});
