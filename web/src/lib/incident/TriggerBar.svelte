<script lang="ts">
	import Icon from "#lib/components/Icon.svelte";
	import { SegmentedControl, SegmentedControlItem } from "@ui-sdk/svelte/segmented-control";
	import { Toolbar, ToolbarButton } from "@ui-sdk/svelte/toolbar";
	import { live } from "#lib/live.svelte.ts";
	import { isRealFailureType, SHORTCUT_TYPES, type RealFailureType } from "#lib/types.ts";
	import { actionKeyLabel } from "#lib/shell/nav.ts";
	import type { IconName } from "#lib/icons.ts";
	import { APPROVAL_GATE_ID } from "./util.ts";

	const SHORT: Record<RealFailureType, string> = {
		bad_config_deploy: "Real app",
		corrupted_price_cache: "Real cache",
		upstream_discounts_outage: "Real upstream",
		silent_pricing_bug: "Real silent",
	};
	const INJECT: Record<RealFailureType, string> = {
		bad_config_deploy: "Break the real app",
		corrupted_price_cache: "Poison real cache",
		upstream_discounts_outage: "Break upstream",
		silent_pricing_bug: "Inject silent bug",
	};

	let { selected = $bindable() }: { selected: RealFailureType } = $props();

	const status = $derived(live.health?.status);
	const active = $derived(status && status !== "HEALTHY" && isRealFailureType(live.health?.failureType) ? live.health.failureType : null);
	const shown = $derived(active ?? selected);

	type Primary = { label: string; icon: IconName; run: (() => void) | null };
	const primary = $derived.by((): Primary => {
		if (live.waitingRun) return { label: "Review approval", icon: "front_hand", run: reviewApproval };
		if (live.liveRun) return { label: "Running…", icon: "progress_activity", run: null };
		if (status === "HEALING") return { label: "Verifying…", icon: "progress_activity", run: null };
		if (status === "DEGRADED") return { label: "Remediate", icon: "bolt", run: () => void live.remediate() };
		if (status === "HEALTHY") return { label: INJECT[selected], icon: "bolt", run: () => void live.inject(selected) };
		return { label: "Loading…", icon: "progress_activity", run: null };
	});

	const hint = $derived.by(() => {
		if (live.waitingRun) return "The run is waiting for you: approve or reject its fix below.";
		if (live.liveRun) return "A run is in progress. Follow its phases below.";
		if (status === "HEALING") return "A fix is being verified.";
		if (status === "DEGRADED") return "After the fix, Triage sends fresh requests to the checkout API. Verify passes only if none return 5xx or violate pricing invariants.";
		if (shown === "corrupted_price_cache") return "Poisons the checkout API Worker's SQLite price cache so every request fails with a SyntaxError. Purging the cache is irreversible and requires human approval.";
		if (shown === "upstream_discounts_outage") return "Breaks the upstream discounts Worker called over a Service Binding so checkout answers 502 Bad Gateway. Mitigated by opening Checkout's circuit breaker to serve static fallback pricing.";
		if (shown === "silent_pricing_bug") return "Pushes config v3 (125% stacked discount) so Checkout still returns HTTP 200 OK with negative totals. Triage detects and verifies payload invariants independently.";
		return "Pushes a bad config to a real checkout API Worker, which then throws on every request.";
	});

	function reviewApproval() {
		const gate = document.getElementById(APPROVAL_GATE_ID);
		gate?.scrollIntoView({ block: "nearest" });
		(gate?.querySelector("input") ?? gate)?.focus();
	}

	const item =
		"px-gutter-md py-gutter-xs rounded font-label text-label-lg text-on-surface-variant border border-outline-variant bg-surface-container-low transition-colors duration-state-change ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary hover:border-primary data-checked:bg-primary data-checked:text-on-primary data-checked:border-primary data-readonly:hover:border-outline-variant data-readonly:data-unchecked:opacity-60";
</script>

<section aria-label="Incident controls" class="p-gutter-md rounded-md bg-surface-container border border-outline-variant flex flex-col gap-gutter-sm">
	<Toolbar aria-label="Incident controls" class="flex flex-col md:flex-row md:items-center gap-gutter-sm">
		<SegmentedControl
			aria-label="Failure to inject"
			value={shown}
			readOnly={status !== "HEALTHY" || live.busy}
			onValueChange={(value) => {
				selected = SHORTCUT_TYPES.find((t) => t === value) ?? selected;
			}}
			class="grid grid-cols-2 md:flex md:flex-wrap gap-gutter-xs"
		>
			{#each SHORTCUT_TYPES as failureType, i (failureType)}
				<SegmentedControlItem value={failureType} title="{failureType} ({actionKeyLabel(String(i + 1))})" class={item}>{SHORT[failureType]}</SegmentedControlItem>
			{/each}
		</SegmentedControl>

		<div class="flex items-center gap-gutter-xs md:ml-auto">
			<ToolbarButton
				disabled={primary.run === null || live.busy}
				aria-describedby="trigger-hint"
				onclick={() => primary.run?.()}
				class="flex-1 md:flex-none inline-flex items-center justify-center gap-gutter-sm px-gutter-lg py-gutter-sm rounded bg-primary text-on-primary hover:bg-primary-container active:translate-y-px transition-colors duration-state-change ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 aria-disabled:opacity-60 aria-disabled:hover:bg-primary aria-disabled:active:translate-y-0"
			>
				<Icon name={primary.icon} class={[primary.icon === "progress_activity" && "animate-spin"]} size={18} />
				<span class="font-label text-label-lg">{primary.label}</span>
			</ToolbarButton>
		</div>
	</Toolbar>
	<p id="trigger-hint" class="font-body text-body-md text-on-surface-variant text-pretty">{hint}</p>
</section>
