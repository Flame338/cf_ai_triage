import { describe, expect, it } from "vitest";
import { CHAOS_ID_PREFIX } from "../../src/core/chaos";
import {
	CUSTOM_RUNBOOK_ID,
	CUSTOM_RUNBOOK_PREFIX,
	MAX_CUSTOM_BURST_LINES,
	MAX_CUSTOM_LINE_LENGTH,
	MAX_CUSTOM_RUNBOOKS,
	MAX_RUNBOOK_BODY,
	MAX_RUNBOOK_TITLE,
	MAX_SERVICE_NAME,
	buildCustomBurstDocs,
	decodeCustomBurstInput,
	decodeRunbookInput,
	isCustomRunbookId,
	normalizeCustomLogLine,
	previewCustomBurst,
	slugifyRunbookId,
} from "../../src/core/playground";

const NOW = Date.UTC(2026, 11, 18, 12, 0, 0);

describe("custom runbook identifiers and decoding", () => {
	it("validates custom runbook IDs and rejects seeded IDs", () => {
		expect(isCustomRunbookId(`${CUSTOM_RUNBOOK_PREFIX}foo-123`)).toBe(true);
		expect(isCustomRunbookId("rb-db-pool-exhaustion")).toBe(false);
		expect(isCustomRunbookId("rb-custom-")).toBe(false);
		expect(isCustomRunbookId("rb-custom-Upper")).toBe(false);
		expect(isCustomRunbookId(`rb-custom-${"a".repeat(49)}`)).toBe(false);
	});

	it("slugifies titles into valid custom runbook IDs within length limits", () => {
		const normal = slugifyRunbookId("Checkout Worker Stall Mitigation!", "abc123");
		expect(normal).toBe("rb-custom-checkout-worker-stall-mitigation-abc123");
		expect(CUSTOM_RUNBOOK_ID.test(normal)).toBe(true);

		const emoji = slugifyRunbookId("🔥🔥🔥 ---", "dead01");
		expect(emoji).toBe("rb-custom-runbook-dead01");
		expect(CUSTOM_RUNBOOK_ID.test(emoji)).toBe(true);

		const long = slugifyRunbookId("alpha ".repeat(40), "ff00aa");
		expect(CUSTOM_RUNBOOK_ID.test(long)).toBe(true);
		expect(long.endsWith("-ff00aa")).toBe(true);
	});

	it("decodes RunbookInput and enforces bounds", () => {
		expect(MAX_CUSTOM_RUNBOOKS).toBe(10);
		expect(decodeRunbookInput({ title: "  My Runbook  ", body: "  Steps here  ", failureType: "" })).toEqual({
			ok: true,
			value: { title: "My Runbook", body: "Steps here", failureType: null },
		});
		expect(decodeRunbookInput({ title: "A", body: "B", failureType: "db_pool_exhaustion" })).toEqual({
			ok: true,
			value: { title: "A", body: "B", failureType: "db_pool_exhaustion" },
		});
		expect(decodeRunbookInput({ title: "   ", body: "B" }).ok).toBe(false);
		expect(decodeRunbookInput({ title: "A".repeat(MAX_RUNBOOK_TITLE + 1), body: "B" }).ok).toBe(false);
		expect(decodeRunbookInput({ title: "A", body: "B".repeat(MAX_RUNBOOK_BODY + 1) }).ok).toBe(false);
		expect(decodeRunbookInput({ title: "A", body: "B", failureType: "unknown_fault" }).ok).toBe(false);
	});
});

describe("custom burst decoding, normalization, and template preview", () => {
	it("decodes CustomBurstInput with defaults and bounds", () => {
		expect(decodeCustomBurstInput({ lines: ["  ERROR boom  "] })).toEqual({
			ok: true,
			value: { service: "custom-service", lines: ["ERROR boom"], failureType: null },
		});
		expect(decodeCustomBurstInput({ service: "  edge.api_1  ", lines: ["timeout"], failureType: "upstream_502_cascade" })).toEqual({
			ok: true,
			value: { service: "edge.api_1", lines: ["timeout"], failureType: "upstream_502_cascade" },
		});
		expect(decodeCustomBurstInput({ service: "a".repeat(MAX_SERVICE_NAME + 1), lines: ["x"] }).ok).toBe(false);
		expect(decodeCustomBurstInput({ service: "-bad", lines: ["x"] }).ok).toBe(false);
		expect(decodeCustomBurstInput({ lines: [] }).ok).toBe(false);
		expect(decodeCustomBurstInput({ lines: Array.from({ length: MAX_CUSTOM_BURST_LINES + 1 }, () => "err") }).ok).toBe(false);
		expect(decodeCustomBurstInput({ lines: ["   "] }).ok).toBe(false);
		expect(decodeCustomBurstInput({ lines: ["x".repeat(MAX_CUSTOM_LINE_LENGTH + 1)] }).ok).toBe(false);
	});

	it("normalizes timestamped, leveled, and bare log lines", () => {
		const ts = new Date(NOW).toISOString();
		expect(normalizeCustomLogLine(`${ts} WARN pool nearly full`, "orders-api", NOW)).toEqual({
			level: "WARN",
			title: "orders-api WARN",
			body: `${ts} WARN pool nearly full`,
		});
		expect(normalizeCustomLogLine("INFO recovered cleanly", "orders-api", NOW)).toEqual({
			level: "INFO",
			title: "orders-api INFO",
			body: `${ts} INFO recovered cleanly`,
		});
		expect(normalizeCustomLogLine("connection reset by peer", "orders-api", NOW)).toEqual({
			level: "ERROR",
			title: "orders-api ERROR",
			body: `${ts} ERROR connection reset by peer`,
		});
	});

	it("builds chaos log documents and previews templates + KEDB match", () => {
		const input = {
			service: "checkout-worker",
			lines: [
				"ERROR checkout-worker timed out after 1500ms calling 10.0.1.5:8080",
				"ERROR checkout-worker timed out after 2400ms calling 10.0.1.9:8080",
			],
			failureType: null,
		};
		const docs = buildCustomBurstDocs(input, 7, NOW);
		expect(docs).toHaveLength(2);
		expect(docs[0].id.startsWith(`${CHAOS_ID_PREFIX}000007-01`)).toBe(true);
		expect(docs[1].createdAtMs).toBe(NOW + 1);

		const miss = previewCustomBurst(input, [], NOW);
		expect(miss.templates).toEqual(["ERROR <*> timed out after <*> calling <*>"]);
		expect(miss.match.hit).toBe(false);

		const hit = previewCustomBurst(input, [{ id: "ke-1", templates: miss.templates }], NOW);
		expect(hit.match).toMatchObject({ hit: true, entry: { id: "ke-1" }, overlap: { jaccard: 1, containment: 1 } });
	});
});
