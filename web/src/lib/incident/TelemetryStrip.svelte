<script lang="ts">
	import { isLive, live } from "#lib/live.svelte.ts";
	import type { RunView } from "#lib/types.ts";
	import { percent, shortId } from "./util.ts";

	let { run }: { run: RunView | null } = $props();

	const kedb = $derived(run?.proposal?.source === "kedb" ? run.proposal : null);
	const card = "h-full p-gutter-md rounded-md bg-surface-container border border-outline-variant flex flex-col justify-between gap-gutter-xs";
	const tone = $derived(
		live.health?.status === "HEALTHY"
			? "bg-tertiary-container text-on-tertiary-container"
			: live.health?.status === "HEALING"
				? "bg-secondary-container text-on-secondary-container"
				: live.health?.status === "DEGRADED"
					? "bg-error-container text-on-error-container"
					: "bg-surface-container-high text-on-surface-variant",
	);
</script>

<section aria-label="Incident telemetry" class="grid grid-cols-2 md:grid-cols-4 gap-gutter-md items-stretch">
	<article class="{card} max-md:hidden">
		<span class="font-label text-label-sm text-on-surface-variant">Health</span>
		<div class="flex flex-wrap items-center gap-gutter-xs">
			<span class="px-gutter-sm py-gutter-xs rounded-sm font-mono text-mono-sm transition-colors duration-state-change ease-out {tone}">{live.health?.status ?? "…"}</span>
			{#if live.health?.failureType}<span class="font-mono text-mono-sm text-on-surface-variant">{#each live.health.failureType.split("_") as part, i (i)}{i > 0 ? "_" : ""}<wbr />{part}{/each}</span>{/if}
		</div>
	</article>
	<article class={card}>
		<span class="font-label text-label-sm text-on-surface-variant">{run && isLive(run) ? "Active run" : "Last run"}</span>
		<span class="font-mono text-mono-md text-on-surface tabular-nums truncate" title={run?.id ?? ""}>{run ? shortId(run.id) : "—"}</span>
	</article>
	<article class={card}>
		<span class="font-label text-label-sm text-on-surface-variant">KEDB match</span>
		{#if kedb}
			<span class="font-mono text-mono-md text-tertiary tabular-nums" title="Jaccard {kedb.overlap.jaccard.toFixed(2)}, containment {kedb.overlap.containment.toFixed(2)}">
				{percent(kedb.overlap.jaccard)} <span class="text-mono-sm text-on-surface-variant">({shortId(kedb.knownErrorId)})</span>
			</span>
		{:else}
			<span class="font-mono text-mono-md text-on-surface-variant">—</span>
		{/if}
	</article>
	<article class="{card} max-md:hidden">
		<span class="font-label text-label-sm text-on-surface-variant">Resolution path</span>
		<span class="font-mono text-mono-md text-on-surface">{run?.path === "kedb" ? "Fast KEDB" : run?.path === "llama" ? "LuxCore + Llama" : "—"}</span>
	</article>
</section>
