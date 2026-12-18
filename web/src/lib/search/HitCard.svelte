<script lang="ts">
	import { live } from "#lib/live.svelte.ts";
	import { CUSTOM_RUNBOOK_PREFIX, type SearchHit } from "#lib/types.ts";
	import PostmortemDrawer from "#lib/components/PostmortemDrawer.svelte";
	import Highlighted from "./Highlighted.svelte";
	import { shortId } from "./text.ts";

	let { hit, topScore, onforget, onedit, ondeleteRunbook }: {
		hit: SearchHit;
		topScore: number;
		onforget: (id: string) => void;
		onedit?: (id: string) => void;
		ondeleteRunbook?: (id: string) => void;
	} = $props();

	let open = $state(false);
	const learned = $derived(hit.id.startsWith("pm-learned-"));
	const customRunbook = $derived(hit.kind === "runbook" && hit.id.startsWith(CUSTOM_RUNBOOK_PREFIX));
	const known = $derived(learned && hit.failure_type !== null ? live.knownErrors.find((ke) => ke.failureType === hit.failure_type) : undefined);
	const bar = $derived(topScore > 0 ? Math.max(4, Math.min(100, (hit.score / topScore) * 100)) : 0);
	const expandable = $derived(hit.kind === "postmortem");
	const badge = $derived(hit.kind === "postmortem" ? "bg-surface-container-high text-on-surface-variant" : hit.kind === "runbook" ? "bg-tertiary-container text-on-tertiary-container" : "bg-surface-container-low text-on-surface-variant border border-outline-variant");
</script>

<article class="p-gutter-lg rounded-md bg-surface-container border border-outline-variant hover:border-primary transition-colors duration-state-change ease-out flex flex-col gap-gutter-sm">
	<div class="flex flex-wrap items-center justify-between gap-gutter-sm">
		<div class="flex flex-wrap items-center gap-gutter-xs min-w-0">
			<span class="px-gutter-sm py-gutter-xs rounded-sm font-label text-label-sm {badge}">{hit.kind}</span>
			{#if customRunbook}
				<span class="px-gutter-sm py-gutter-xs rounded-sm bg-secondary-container text-on-secondary-container font-label text-label-sm">custom</span>
			{/if}
			{#if hit.collapsedCount && hit.collapsedCount > 1}
				<span class="px-gutter-sm py-gutter-xs rounded-sm bg-surface-container-high font-mono text-mono-sm text-on-surface-variant tabular-nums" title="{hit.collapsedCount} matching log lines share this template">×{hit.collapsedCount} similar</span>
			{/if}
			{#if hit.failure_type}
				<span class="px-gutter-sm py-gutter-xs rounded-sm bg-surface-container-low border border-outline-variant font-mono text-mono-sm text-on-surface-variant">{hit.failure_type}</span>
			{/if}
			<code class="font-mono text-mono-sm text-on-surface-variant" title={hit.id}>{shortId(hit.id)}</code>
		</div>
		<span class="flex items-center gap-gutter-sm" title="LuxCore BM25 relevance score. It ranks results for this query and is not a similarity between 0 and 1. The bar is relative to the top hit.">
			<span class="font-mono text-mono-sm text-tertiary tabular-nums">BM25 {hit.score.toFixed(1)}</span>
			<span class="w-16 h-1.5 rounded-full bg-surface-container-high overflow-hidden" aria-hidden="true"><span class="block h-full bg-tertiary" style:width="{bar}%"></span></span>
		</span>
	</div>
	<h2 class="font-title text-title-sm text-on-surface"><span class="font-mono text-mono-sm text-on-surface-variant tabular-nums">{hit.rank}.</span> {hit.title}</h2>
	<p class="font-body text-body-md text-on-surface-variant text-pretty {open ? '' : 'line-clamp-3'}"><Highlighted snippet={hit.snippet} /></p>
	{#if expandable || known || learned || (customRunbook && (onedit || ondeleteRunbook))}
		<div class="flex flex-wrap items-center gap-gutter-md">
			{#if expandable}
				<button type="button" aria-haspopup="dialog" onclick={() => (open = true)} class="font-label text-label-lg text-on-surface underline hover:text-primary focus-visible:ring-2 focus-visible:ring-primary rounded-sm transition-colors duration-state-change ease-out">Show details</button>
			{/if}
			{#if known}
				<a href="/kedb?id={encodeURIComponent(known.id)}" class="font-label text-label-lg text-on-surface underline hover:text-primary focus-visible:ring-2 focus-visible:ring-primary rounded-sm transition-colors duration-state-change ease-out">View in KEDB →</a>
			{/if}
			{#if customRunbook && onedit}
				<button type="button" disabled={live.busy} onclick={() => onedit(hit.id)} class="font-label text-label-lg text-on-surface underline hover:text-primary disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-primary rounded-sm">Edit</button>
			{/if}
			{#if learned}
				<button type="button" disabled={live.busy} onclick={() => onforget(hit.id)} class="ml-auto font-label text-label-lg text-error hover:underline disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-error rounded-sm">Delete</button>
			{:else if customRunbook && ondeleteRunbook}
				<button type="button" disabled={live.busy} onclick={() => ondeleteRunbook(hit.id)} class="ml-auto font-label text-label-lg text-error hover:underline disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-error rounded-sm">Delete</button>
			{/if}
		</div>
	{/if}
</article>

<PostmortemDrawer {open} id={shortId(hit.id)} title={hit.title} onclose={() => (open = false)}>
	{#snippet meta()}
		<span class="font-mono text-mono-sm text-on-surface-variant">{hit.failure_type ?? "no failure type"} · BM25 {hit.score.toFixed(1)}</span>
	{/snippet}
	<p class="font-body text-body-md text-on-surface text-pretty"><Highlighted snippet={hit.snippet} /></p>
	<dl class="mt-gutter-md grid grid-cols-[auto_1fr] gap-x-gutter-md gap-y-gutter-xs font-mono text-mono-sm">
		<dt class="text-on-surface-variant">id</dt>
		<dd class="text-on-surface break-all">{hit.id}</dd>
		<dt class="text-on-surface-variant">source</dt>
		<dd class="text-on-surface">{learned ? "learned from a verified run" : "seed corpus"}</dd>
	</dl>
	{#snippet footer()}
		{#if known}
			<a href="/kedb?id={encodeURIComponent(known.id)}" class="font-label text-label-lg text-on-surface underline hover:text-primary">View in KEDB →</a>
		{/if}
	{/snippet}
</PostmortemDrawer>
