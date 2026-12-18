<script lang="ts">
	import Icon from "#lib/components/Icon.svelte";
	import type { MttrComparison, PathSummary, RunPhase } from "#lib/types.ts";
	import { PHASE_LABELS, PHASE_ORDER, seconds, shortId } from "./util.ts";

	let { comparison }: { comparison: MttrComparison } = $props();

	const PHASE_BAR: Record<RunPhase, string> = {
		logs: "bg-outline",
		diagnosis: "bg-secondary",
		approval: "bg-primary",
		apply: "bg-tertiary",
		verify: "bg-tertiary/60",
	};

	const chip = "px-gutter-sm py-gutter-xs rounded-sm font-label text-label-sm tabular-nums";

	function segmentsFor(summary: PathSummary) {
		const raw = PHASE_ORDER.map((phase) => ({ phase, ms: summary.phases[phase] ?? 0 })).filter((s) => s.ms > 0);
		const total = raw.reduce((acc, s) => acc + s.ms, 0) || 1;
		return raw.map((s) => ({
			phase: s.phase,
			label: PHASE_LABELS[s.phase],
			ms: s.ms,
			pct: (s.ms / total) * 100,
			color: PHASE_BAR[s.phase],
		}));
	}

	const savedText = $derived.by(() => {
		if (comparison.savedMs === null) return null;
		if (comparison.savedMs > 0) {
			const ratio = comparison.speedupRatio !== null ? ` · ${comparison.speedupRatio.toFixed(1)}× speedup` : "";
			return `${seconds(comparison.savedMs)} faster${ratio}`;
		}
		if (comparison.savedMs < 0) return `${seconds(Math.abs(comparison.savedMs))} slower`;
		return "0 ms delta";
	});

	const singlePathPrompt = $derived(
		comparison.fast === null
			? "Trigger the same failure again to measure the KEDB fast path against this baseline."
			: comparison.slow === null
				? "Complete a LuxCore + Llama slow-path run to compare end-to-end MTTR and neuron cost."
				: null,
	);
</script>

<section aria-label="End-to-end MTTR comparison" class="p-gutter-md rounded-md bg-surface-container border border-outline-variant flex flex-col gap-gutter-md">
	<div class="flex flex-wrap items-center justify-between gap-gutter-sm">
		<div class="flex items-center gap-gutter-xs">
			<Icon name="bolt" size={18} class="text-tertiary" />
			<h2 class="font-title text-title-sm text-on-surface">End-to-end MTTR & neuron comparison</h2>
		</div>
		{#if comparison.fast && comparison.slow}
			<div class="flex flex-wrap items-center gap-gutter-xs">
				{#if savedText}
					<span class="{chip} bg-tertiary-container text-on-tertiary-container">{savedText}</span>
				{/if}
				{#if comparison.savedNeurons !== null}
					<span class="{chip} bg-secondary-container text-on-secondary-container">{comparison.savedNeurons} neurons saved</span>
				{/if}
			</div>
		{/if}
	</div>

	<div class="grid grid-cols-1 md:grid-cols-2 gap-gutter-md">
		{#each [
			{ key: "fast" as const, title: "Fast path (KEDB)", summary: comparison.fast, tone: "border-tertiary/40 bg-surface-container-low" },
			{ key: "slow" as const, title: "Slow path (Llama)", summary: comparison.slow, tone: "border-outline-variant bg-surface-container-low" },
		] as card (card.key)}
			<div class="p-gutter-md rounded border {card.tone} flex flex-col gap-gutter-sm">
				<div class="flex flex-wrap items-center justify-between gap-gutter-xs">
					<span class="font-label text-label-lg text-on-surface">{card.title}</span>
					{#if card.summary}
						<span class="{chip} bg-surface-container-high text-on-surface-variant">{card.summary.neurons} neurons</span>
					{/if}
				</div>
				{#if card.summary}
					{@const segments = segmentsFor(card.summary)}
					<div class="flex flex-wrap items-baseline justify-between gap-gutter-xs">
						<span class="font-mono text-headline-md text-on-surface tabular-nums">{seconds(card.summary.totalMs)}</span>
						<span class="font-mono text-mono-sm text-on-surface-variant tabular-nums">
							{shortId(card.summary.runId)}
							{#if card.summary.diagnoseMs !== null}
								· diagnose {seconds(card.summary.diagnoseMs)}
							{/if}
							{#if card.summary.count > 1}
								· avg {seconds(card.summary.avgTotalMs)} ({card.summary.count} runs)
							{/if}
						</span>
					</div>
					<div class="h-3 w-full rounded-sm bg-surface-container-high overflow-hidden flex" role="img" aria-label="{card.title} phase breakdown">
						{#each segments as seg (seg.phase)}
							<div class="{seg.color} h-full" style="width: {seg.pct}%" title="{seg.label}: {seconds(seg.ms)}"></div>
						{/each}
					</div>
				{:else}
					<p class="font-body text-body-md text-on-surface-variant">Not measured yet.</p>
				{/if}
			</div>
		{/each}
	</div>

	<div class="flex flex-wrap items-center justify-between gap-gutter-sm">
		<div class="flex flex-wrap items-center gap-gutter-md font-label text-label-sm text-on-surface-variant">
			{#each PHASE_ORDER as phase (phase)}
				<span class="inline-flex items-center gap-gutter-xs">
					<span class="inline-block size-2.5 rounded-xs {PHASE_BAR[phase]}"></span>
					<span>{PHASE_LABELS[phase]}</span>
				</span>
			{/each}
		</div>
		{#if singlePathPrompt}
			<p class="font-body text-body-md text-on-surface-variant text-pretty">{singlePathPrompt}</p>
		{/if}
	</div>
</section>
