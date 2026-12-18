<script lang="ts">
	import { onMount } from "svelte";
	import { MediaQuery } from "svelte/reactivity";
	import { Tabs, TabsList, TabsPanel, TabsTab } from "@ui-sdk/svelte/tabs";
	import { serverNow } from "#lib/api.ts";
	import { live, isLive } from "#lib/live.svelte.ts";
	import ApprovalGate from "#lib/incident/ApprovalGate.svelte";
	import HowItWorks from "#lib/incident/HowItWorks.svelte";
	import LiveLogPanel from "#lib/incident/LiveLogPanel.svelte";
	import MttrComparison from "#lib/incident/MttrComparison.svelte";
	import RunCard from "#lib/incident/RunCard.svelte";
	import RealAppEvidence from "#lib/incident/RealAppEvidence.svelte";
	import TriggerBar from "#lib/incident/TriggerBar.svelte";
	import LiveTraffic from "#lib/incident/LiveTraffic.svelte";
	import { compareRuns, SHORTCUT_TYPES, type RealFailureType } from "#lib/types.ts";

	const wide = new MediaQuery("min-width: 768px");
	const roomy = "lg:grid lg:grid-cols-12 lg:gap-gutter-xl lg:items-start flex flex-col gap-gutter-lg";
	const tab = "flex-1 px-gutter-md py-gutter-xs rounded-sm font-label text-label-lg text-on-surface-variant transition-colors duration-state-change ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary data-selected:bg-primary data-selected:text-on-primary";

	let selectedId = $state<string | null>(null);
	const FAILURE_KEY = "failure";
	let failure = $state<RealFailureType>(SHORTCUT_TYPES.find((t) => t === localStorage.getItem(FAILURE_KEY)) ?? "bad_config_deploy");
	let now = $state(serverNow());

	const run = $derived(live.runs.find((r) => r.id === selectedId) ?? null);
	const comparison = $derived(compareRuns(live.runs));

	$effect(() => {
		const target = live.waitingRun?.id ?? live.liveRun?.id;
		if (target) selectedId = target;
	});
	$effect(() => {
		if (selectedId === null || !live.runs.some((r) => r.id === selectedId)) selectedId = live.runs[0]?.id ?? null;
	});

	$effect(() => localStorage.setItem(FAILURE_KEY, failure));

	function select(id: string) {
		selectedId = id;
		void live.refreshRun(id);
	}

	onMount(() => {
		let tickCount = 0;
		const timer = setInterval(() => {
			now = serverNow();
			const active = run && isLive(run) ? run : live.liveRun;
			if (active && ++tickCount % 2 === 0) void live.refreshRun(active.id);
		}, 1000);
		return () => clearInterval(timer);
	});
</script>

<svelte:head><title>Incident · Triage</title></svelte:head>

<div class="flex flex-col gap-gutter-md md:gap-gutter-lg">
	<h1 class="sr-only">Incident</h1>
	<HowItWorks />
	<TriggerBar bind:selected={failure} />
	{#if live.loaded}<LiveTraffic />{/if}
	{#if live.waitingRun}<ApprovalGate run={live.waitingRun} />{/if}
	{#if !live.loaded}
		<p class="font-body text-body-md text-on-surface-variant">Loading your sandbox…</p>
	{:else if wide.current}
		<div class={roomy}>
			<div class="lg:col-span-7"><RunCard {run} {now} onselect={select} /></div>
			<div class="lg:col-span-5"><LiveLogPanel /></div>
		</div>
	{:else}
		<Tabs defaultValue="run" class="flex flex-col gap-gutter-sm">
			<TabsList aria-label="Incident views" class="flex gap-gutter-xs p-gutter-xs rounded bg-surface-container border border-outline-variant">
				<TabsTab value="run" class={tab}>Run</TabsTab>
				<TabsTab value="logs" class={tab}>Logs <span class="font-mono text-mono-sm tabular-nums opacity-80">{live.logs.length}</span></TabsTab>
			</TabsList>
			<TabsPanel value="run"><RunCard {run} {now} onselect={select} /></TabsPanel>
			<TabsPanel value="logs"><LiveLogPanel /></TabsPanel>
		</Tabs>
	{/if}
	{#if live.loaded && (comparison.fast !== null || comparison.slow !== null)}<MttrComparison {comparison} />{/if}
	{#if live.loaded}<RealAppEvidence />{/if}
</div>
