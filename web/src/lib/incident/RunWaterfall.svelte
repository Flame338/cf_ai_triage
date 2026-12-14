<script lang="ts">
	import { Waterfall, WaterfallBar, WaterfallCell, WaterfallRow, WaterfallRowHeader, type WaterfallData } from "@ui-sdk/svelte/waterfall";
	import type { RunView } from "#lib/types.ts";
	import { PHASE_LABELS, seconds } from "./util.ts";

	let { run, now }: { run: RunView; now: number } = $props();

	const spans = $derived.by(() => {
		const timed = run.phases.filter((p) => p.startMs !== null);
		const base = run.startedAtMs ?? timed[0]?.startMs ?? 0;
		return timed.map((p) => {
			const start = (p.startMs ?? base) - base;
			const duration = Math.max(0, (p.endMs ?? now) - (p.startMs ?? base));
			return { value: p.phase, label: PHASE_LABELS[p.phase], start, duration, state: p.state };
		});
	});
	const items = $derived<WaterfallData>(spans.map(({ value, label, start, duration }) => ({ value, label, start, duration })));
	const total = $derived(spans.reduce((end, s) => Math.max(end, s.start + s.duration), 0));
</script>

{#if spans.length > 0}
	<div class="flex flex-col gap-gutter-xs">
		<div class="flex items-center justify-between font-label text-label-sm text-on-surface-variant">
			<span>Time per phase</span>
			<span class="font-mono text-mono-sm tabular-nums">{seconds(total)} total</span>
		</div>
		<Waterfall aria-label="Time per phase" {items} getBarLabel={(item) => `${item.label} took ${seconds(item.duration)}`} class="flex flex-col">
			{#each spans as span (span.value)}
				<WaterfallRow value={span.value} data-phase-state={span.state} class="flex items-center gap-gutter-sm h-7 px-gutter-xs rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-primary data-selected:bg-surface-container-low">
					<WaterfallRowHeader class="w-20 shrink-0 font-mono text-mono-sm text-on-surface truncate">{span.label}</WaterfallRowHeader>
					<WaterfallCell class="w-16 shrink-0 font-mono text-mono-sm text-on-surface-variant tabular-nums text-right">{seconds(span.duration)}</WaterfallCell>
					<WaterfallBar class="flex-1 self-stretch" />
				</WaterfallRow>
			{/each}
		</Waterfall>
	</div>
{/if}
