import { describe, expect, it } from "vitest";
import { isRecord, parseAiJson, parseSearchQuery } from "../../src/core/boundaries";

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
});
