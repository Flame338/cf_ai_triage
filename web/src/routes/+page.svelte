<script lang="ts">
	import { onMount } from "svelte";
	import { live, isLive } from "#lib/live.svelte.ts";
	import ApprovalGate from "#lib/incident/ApprovalGate.svelte";
	import FailureInjector from "#lib/incident/FailureInjector.svelte";
	import LiveLogPanel from "#lib/incident/LiveLogPanel.svelte";
	import RemediatePanel from "#lib/incident/RemediatePanel.svelte";
	import RunCard from "#lib/incident/RunCard.svelte";
	import RunList from "#lib/incident/RunList.svelte";
	import TelemetryStrip from "#lib/incident/TelemetryStrip.svelte";

	let selectedId = $state<string | null>(null);
	let now = $state(Date.now());

	const run = $derived(live.runs.find((r) => r.id === selectedId) ?? null);

	// Follow the run that needs attention: one waiting for a human, else the newest live one.
	$effect(() => {
		const target = live.waitingRun?.id ?? live.liveRun?.id;
		if (target) selectedId = target;
	});
	// Otherwise settle on the newest run once they load, and again if the selected one disappears.
	$effect(() => {
		if (selectedId === null || !live.runs.some((r) => r.id === selectedId)) selectedId = live.runs[0]?.id ?? null;
	});

	// A live run's status changes without an event (it completes after its last write), so poll it and tick the stabilize countdown.
	onMount(() => {
		let tickCount = 0;
		const timer = setInterval(() => {
			now = Date.now();
			const active = run && isLive(run) ? run : live.liveRun;
			if (active && ++tickCount % 2 === 0) void live.refreshRun(active.id);
		}, 1000);
		return () => clearInterval(timer);
	});
</script>

<svelte:head><title>Incident · Triage</title></svelte:head>

<div class="flex flex-col gap-gutter-lg md:grid md:grid-cols-12 md:gap-gutter-xl md:items-start">
	<div class="max-md:contents md:col-span-4 md:flex md:flex-col md:gap-gutter-lg">
		<div class="max-md:order-2"><FailureInjector /></div>
		<div class="max-md:order-3"><RemediatePanel /></div>
		<div class="max-md:order-6"><RunList {selectedId} onselect={(r) => { selectedId = r.id; void live.refreshRun(r.id); }} /></div>
	</div>
	<div class="max-md:contents md:col-span-8 md:flex md:flex-col md:gap-gutter-md">
		<div class="max-md:order-1"><TelemetryStrip {run} /></div>
		<div class="max-md:order-4"><RunCard {run} {now} /></div>
		{#if run?.awaitingApproval}<div class="max-md:order-5"><ApprovalGate {run} /></div>{/if}
		<div class="max-md:order-7"><LiveLogPanel /></div>
	</div>
</div>
