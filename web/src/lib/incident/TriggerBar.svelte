<script lang="ts">
	import Icon from "#lib/components/Icon.svelte";
	import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@ui-sdk/svelte/popover";
	import { SegmentedControl, SegmentedControlItem } from "@ui-sdk/svelte/segmented-control";
	import { Toolbar, ToolbarButton } from "@ui-sdk/svelte/toolbar";
	import { live } from "#lib/live.svelte.ts";
	import { isRealFailureType, SHORTCUT_TYPES, type FailureType, type PostActionScenario } from "#lib/types.ts";
	import { actionKeyLabel } from "#lib/shell/nav.ts";
	import type { IconName } from "#lib/icons.ts";
	import { APPROVAL_GATE_ID } from "./util.ts";

	const SHORT: Record<FailureType, string> = {
		db_pool_exhaustion: "DB pool",
		upstream_502_cascade: "502 cascade",
		oom_memory_leak: "OOM leak",
		bad_config_deploy: "Real app",
		corrupted_price_cache: "Real cache",
		upstream_discounts_outage: "Real upstream",
		silent_pricing_bug: "Real silent",
	};
	const INJECT: Record<FailureType, string> = {
		db_pool_exhaustion: "Inject DB pool exhaustion",
		upstream_502_cascade: "Inject upstream 502 cascade",
		oom_memory_leak: "Inject OOM memory leak",
		bad_config_deploy: "Break the real app",
		corrupted_price_cache: "Poison real cache",
		upstream_discounts_outage: "Break upstream",
		silent_pricing_bug: "Inject silent bug",
	};
	const SCENARIOS: { value: PostActionScenario; label: string; hint: string }[] = [
		{ value: "heals", label: "the fix works", hint: "Clean logs after the fix; verify passes and the KEDB keeps it." },
		{ value: "persists", label: "the fix fails", hint: "Errors continue; verify fails and the fix is not kept." },
		{ value: "silent", label: "no signal", hint: "No logs after the fix; verify is inconclusive and escalates." },
	];

	let { selected = $bindable() }: { selected: FailureType } = $props();
	let scenario = $state<PostActionScenario>("heals");

	const status = $derived(live.health?.status);
	const active = $derived(status && status !== "HEALTHY" ? (live.health?.failureType ?? null) : null);
	const shown = $derived(active ?? selected);
	const real = $derived(isRealFailureType(shown));

	type Primary = { label: string; icon: IconName; run: (() => void) | null };
	const primary = $derived.by((): Primary => {
		if (live.waitingRun) return { label: "Review approval", icon: "front_hand", run: reviewApproval };
		if (live.liveRun) return { label: "Running…", icon: "progress_activity", run: null };
		if (status === "HEALING") return { label: "Verifying…", icon: "progress_activity", run: null };
		if (status === "DEGRADED") return { label: "Remediate", icon: "bolt", run: () => void live.remediate(scenario) };
		if (status === "HEALTHY") return { label: INJECT[selected], icon: isRealFailureType(selected) ? "bolt" : "play_arrow", run: () => void live.inject(selected) };
		return { label: "Loading…", icon: "progress_activity", run: null };
	});

	const hint = $derived.by(() => {
		if (live.waitingRun) return "The run is waiting for you: approve or reject its fix below.";
		if (live.liveRun) return "A run is in progress. Follow its phases below.";
		if (status === "HEALING") return "A fix is being verified.";
		if (status === "DEGRADED" && real) return "After the fix, Triage sends fresh requests to the real checkout API. Verify passes only if none return 5xx or violate pricing invariants.";
		if (status === "DEGRADED") return "Remediate diagnoses the failure, picks a fix, applies it and checks it worked. A failure Triage has fixed before skips the diagnosis.";
		if (shown === "corrupted_price_cache") return "Poisons the checkout API Worker's SQLite price cache so every request fails with a SyntaxError. Purging the cache is irreversible and requires human approval.";
		if (shown === "upstream_discounts_outage") return "Breaks the upstream discounts Worker called over a Service Binding so checkout answers 502 Bad Gateway. Mitigated by opening Checkout's circuit breaker to serve static fallback pricing.";
		if (shown === "silent_pricing_bug") return "Pushes config v3 (125% stacked discount) so Checkout still returns HTTP 200 OK with negative totals. Triage detects and verifies payload invariants independently.";
		if (real) return "Pushes a bad config to a real checkout API Worker, which then throws on every request.";
		return "Simulated failures are log bursts. Pick one and inject it, then remediate.";
	});

	function reviewApproval() {
		const gate = document.getElementById(APPROVAL_GATE_ID);
		gate?.scrollIntoView({ block: "nearest" });
		(gate?.querySelector("input") ?? gate)?.focus();
	}

	const item =
		"px-gutter-md py-gutter-xs rounded font-label text-label-lg text-on-surface-variant border border-outline-variant bg-surface-container-low transition-colors duration-state-change ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary hover:border-primary data-checked:bg-primary data-checked:text-on-primary data-checked:border-primary data-readonly:hover:border-outline-variant data-readonly:data-unchecked:opacity-60";
	const secondary =
		"inline-flex items-center justify-center gap-gutter-xs px-gutter-md py-gutter-xs rounded border border-outline-variant bg-surface-container text-on-surface-variant font-label text-label-lg hover:border-primary hover:text-on-surface transition-colors duration-state-change ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary aria-disabled:opacity-50 aria-disabled:hover:border-outline-variant";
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
			{#if !real}
				<Popover>
					<ToolbarButton>
						{#snippet render({ props })}
							<PopoverTrigger {...props} class={secondary} title="Simulated failures repair nothing real, so you choose what the logs show after the fix">
								<Icon name="tune" size={18} />
								<span class="max-md:sr-only">Outcome: <b class="text-on-surface font-medium">{SCENARIOS.find((s) => s.value === scenario)?.label}</b></span>
							</PopoverTrigger>
						{/snippet}
					</ToolbarButton>
					<PopoverContent class="m-0 w-72 p-gutter-md rounded-md bg-surface-container border border-outline-variant shadow-lg flex flex-col gap-gutter-sm">
						<PopoverTitle class="font-label text-label-lg text-on-surface">What the logs show after the fix</PopoverTitle>
						{#each SCENARIOS as s (s.value)}
							<label class="flex items-start gap-gutter-sm cursor-pointer">
								<input type="radio" name="scenario" value={s.value} bind:group={scenario} class="mt-1 accent-primary" />
								<span class="flex flex-col">
									<span class="font-mono text-mono-sm text-on-surface">{s.label}</span>
									<span class="font-body text-body-md text-on-surface-variant text-pretty">{s.hint}</span>
								</span>
							</label>
						{/each}
					</PopoverContent>
				</Popover>
			{/if}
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
