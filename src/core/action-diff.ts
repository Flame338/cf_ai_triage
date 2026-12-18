import type { ActionId } from "./actions";
import type { TargetStateSnapshot } from "./target-api";

export type DiffLineKind = "context" | "removed" | "added";

export interface DiffLine {
	kind: DiffLineKind;
	text: string;
}

export interface ActionDiffPreview {
	actionId: ActionId;
	title: string;
	beforeLabel: string;
	afterLabel: string;
	summary: string;
	lines: DiffLine[];
}

export function prettyJson(raw: string): string {
	try {
		const parsed: unknown = JSON.parse(raw);
		return JSON.stringify(parsed, null, 2);
	} catch {
		return raw;
	}
}

export function diffLines(beforeText: string, afterText: string): DiffLine[] {
	const a = beforeText.split("\n");
	const b = afterText.split("\n");
	const m = a.length;
	const n = b.length;
	const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
	for (let i = m - 1; i >= 0; i--) {
		for (let j = n - 1; j >= 0; j--) {
			dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
		}
	}
	const out: DiffLine[] = [];
	let i = 0;
	let j = 0;
	while (i < m || j < n) {
		if (i < m && j < n && a[i] === b[j]) {
			out.push({ kind: "context", text: a[i] });
			i++;
			j++;
		} else if (i < m && (j === n || dp[i + 1][j] >= dp[i][j + 1])) {
			out.push({ kind: "removed", text: a[i] });
			i++;
		} else {
			out.push({ kind: "added", text: b[j] });
			j++;
		}
	}
	return out;
}

export function buildActionDiff(actionId: ActionId, state: TargetStateSnapshot): ActionDiffPreview | null {
	switch (actionId) {
		case "rollback_config": {
			const active = state.activeDeploy;
			const rollback = state.rollbackDeploy;
			const before = prettyJson(active.config);
			if (rollback === null) {
				return {
					actionId,
					title: "Roll back pricing config",
					beforeLabel: `Config v${active.version}`,
					afterLabel: `Config v${active.version}`,
					summary: `No prior deploy exists below config v${active.version}; rollback is a no-op.`,
					lines: before.split("\n").map((text) => ({ kind: "context", text })),
				};
			}
			const after = prettyJson(rollback.config);
			return {
				actionId,
				title: "Roll back pricing config",
				beforeLabel: `Config v${active.version}`,
				afterLabel: `Config v${rollback.version}`,
				summary: `Roll active pricing config from v${active.version} back to v${rollback.version}.`,
				lines: diffLines(before, after),
			};
		}
		case "purge_price_cache": {
			const before = JSON.stringify(
				{
					price_cache_rows: state.cacheRows,
					corrupt_rows: state.corruptCacheRows,
					pricing_read: state.corruptCacheRows > 0 ? "corrupt_cache_500" : "cached",
				},
				null,
				2,
			);
			const after = JSON.stringify(
				{
					price_cache_rows: 0,
					corrupt_rows: 0,
					pricing_read: `cold_recompute_from_v${state.activeDeploy.version}`,
				},
				null,
				2,
			);
			return {
				actionId,
				title: "Purge materialized price_cache",
				beforeLabel: "Live price_cache",
				afterLabel: "Purged price_cache",
				summary: `Delete ${state.cacheRows} cached row${state.cacheRows === 1 ? "" : "s"}${state.corruptCacheRows > 0 ? ` (${state.corruptCacheRows} corrupt)` : ""} and recompute from config v${state.activeDeploy.version}.`,
				lines: diffLines(before, after),
			};
		}
		case "enable_discounts_circuit_breaker": {
			const before = JSON.stringify(
				{
					circuit_breaker: state.circuitBreakerOpen ? "open" : "closed",
					pricing_mode: state.circuitBreakerOpen ? "fallback" : "live",
					upstream_discounts: state.circuitBreakerOpen ? "bypassed" : "called_over_rpc",
				},
				null,
				2,
			);
			const after = JSON.stringify(
				{
					circuit_breaker: "open",
					pricing_mode: "fallback",
					upstream_discounts: "bypassed",
					fallback_discount_pct: 0,
				},
				null,
				2,
			);
			return {
				actionId,
				title: "Open discounts circuit breaker",
				beforeLabel: state.circuitBreakerOpen ? "Breaker open" : "Breaker closed",
				afterLabel: "Breaker open",
				summary: "Bypass upstream discounts RPC and serve static 0% fallback pricing.",
				lines: diffLines(before, after),
			};
		}
		default:
			return null;
	}
}
