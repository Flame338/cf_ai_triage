import { describe, expect, it } from "vitest";
import { buildActionDiff, diffLines, prettyJson } from "../../src/core/action-diff";
import type { TargetStateSnapshot } from "../../src/core/target-api";

const v1Config = JSON.stringify({ currency: "USD", discount: 15, prices: { "sku-tee": 24 } });
const v2Config = JSON.stringify({ currency: "USD", discount: "15%", prices: { "sku-tee": 24 } });

const baseSnapshot: TargetStateSnapshot = {
	activeDeploy: { version: 2, config: v2Config },
	rollbackDeploy: { version: 1, config: v1Config },
	cacheRows: 4,
	corruptCacheRows: 4,
	circuitBreakerOpen: false,
};

describe("prettyJson", () => {
	it("formats valid JSON and falls back to the raw string on invalid JSON", () => {
		expect(prettyJson('{"a":1}')).toBe('{\n  "a": 1\n}');
		expect(prettyJson("{not json")).toBe("{not json");
	});
});

describe("diffLines", () => {
	it("produces deterministic LCS diff lines with removals before additions", () => {
		expect(diffLines("a\nb\nc", "a\nx\nc")).toEqual([
			{ kind: "context", text: "a" },
			{ kind: "removed", text: "b" },
			{ kind: "added", text: "x" },
			{ kind: "context", text: "c" },
		]);
	});
});

describe("buildActionDiff", () => {
	it("diffs active and rollback deploy configs for rollback_config", () => {
		const diff = buildActionDiff("rollback_config", baseSnapshot);
		expect(diff).not.toBeNull();
		expect(diff?.beforeLabel).toBe("Config v2");
		expect(diff?.afterLabel).toBe("Config v1");
		expect(diff?.lines).toContainEqual({ kind: "removed", text: '  "discount": "15%",' });
		expect(diff?.lines).toContainEqual({ kind: "added", text: '  "discount": 15,' });
	});

	it("notes when no prior deploy exists below activeDeploy", () => {
		const diff = buildActionDiff("rollback_config", {
			...baseSnapshot,
			activeDeploy: { version: 1, config: v1Config },
			rollbackDeploy: null,
		});
		expect(diff?.beforeLabel).toBe("Config v1");
		expect(diff?.afterLabel).toBe("Config v1");
		expect(diff?.summary).toContain("No prior deploy");
		expect(diff?.lines.every((l) => l.kind === "context")).toBe(true);
	});

	it("builds a cache purge diff showing live vs purged state", () => {
		const corrupt = buildActionDiff("purge_price_cache", {
			...baseSnapshot,
			activeDeploy: { version: 1, config: v1Config },
		});
		expect(corrupt?.beforeLabel).toBe("Live price_cache");
		expect(corrupt?.afterLabel).toBe("Purged price_cache");
		expect(corrupt?.lines).toContainEqual({ kind: "removed", text: '  "corrupt_rows": 4,' });
		expect(corrupt?.lines).toContainEqual({ kind: "added", text: '  "corrupt_rows": 0,' });
		expect(corrupt?.lines).toContainEqual({ kind: "added", text: '  "pricing_read": "cold_recompute_from_v1"' });

		const clean = buildActionDiff("purge_price_cache", {
			...baseSnapshot,
			activeDeploy: { version: 1, config: v1Config },
			corruptCacheRows: 0,
		});
		expect(clean?.lines).toContainEqual({ kind: "removed", text: '  "pricing_read": "cached"' });
	});

	it("builds a circuit breaker diff for closed and already-open states", () => {
		const closed = buildActionDiff("enable_discounts_circuit_breaker", baseSnapshot);
		expect(closed?.beforeLabel).toBe("Breaker closed");
		expect(closed?.afterLabel).toBe("Breaker open");
		expect(closed?.lines).toContainEqual({ kind: "removed", text: '  "circuit_breaker": "closed",' });
		expect(closed?.lines).toContainEqual({ kind: "added", text: '  "fallback_discount_pct": 0' });

		const open = buildActionDiff("enable_discounts_circuit_breaker", { ...baseSnapshot, circuitBreakerOpen: true });
		expect(open?.beforeLabel).toBe("Breaker open");
	});

	it("returns null for actions without a target diff preview", () => {
		expect(buildActionDiff("cap_retries", baseSnapshot)).toBeNull();
		expect(buildActionDiff("rollback_last_deploy", baseSnapshot)).toBeNull();
	});
});
