<script lang="ts">
	import Icon from "#lib/components/Icon.svelte";
	import Highlight from "./Highlight.svelte";
	import { shortId } from "#lib/incident/util.ts";
	import { groundingOf, messageText, splitCitations, STATE_ID, type ChatMessage } from "./grounding.ts";

	let { message, command = false, streaming = false, onopen }: { message: ChatMessage; command?: boolean; streaming?: boolean; onopen: (id: string) => void } = $props();

	const grounding = $derived(groundingOf(message));
	const text = $derived(messageText(message));
	const pieces = $derived(grounding ? splitCitations(grounding.reply, grounding.citedIds) : [{ kind: "text" as const, text }]);
	const dropped = $derived(grounding?.droppedIds ?? []);
	const icons = { runbook: "menu_book", postmortem: "history_edu", log: "article" } as const;
	const numberOf = (id: string) => (grounding?.sources.findIndex((source) => source.id === id) ?? -1) + 1;
	const chip = "inline-flex items-center px-gutter-xs py-0.5 rounded-sm border border-outline-variant bg-surface-container-low font-mono text-mono-sm align-baseline";
	const marker = "inline-flex items-center ml-0.5 px-1 rounded-sm border border-outline-variant bg-surface-container-low font-mono text-[0.7rem] leading-none py-px align-baseline relative -top-1.5";
</script>

{#snippet cite(id: string)}
	{@const n = numberOf(id)}
	{#if id === STATE_ID || n === 0}
		<span class="{marker} text-on-surface-variant" title={id === STATE_ID ? "Cited from the live sandbox state" : id}>{id === STATE_ID ? "state" : shortId(id)}</span>
	{:else}
		<button type="button" onclick={() => onopen(id)} aria-haspopup="dialog" aria-label="Source {n}: {id}" title={id} class="{marker} text-on-surface hover:border-primary focus-visible:ring-2 focus-visible:ring-primary focus-visible:outline-none transition-colors duration-state-change ease-out">{n}</button>
	{/if}
{/snippet}

<article class="p-gutter-lg rounded-md bg-surface-container border border-outline-variant flex flex-col gap-gutter-md max-w-2xl">
	<div class="flex items-center justify-between gap-gutter-sm">
		<span class="font-label text-label-sm text-tertiary">
			{#if command}Triage · command
			{:else if !grounding}Workers AI · {streaming ? "drafting" : "interrupted"}
			{:else if grounding.citedIds.length}Workers AI · grounded in {grounding.citedIds.length} source{grounding.citedIds.length === 1 ? "" : "s"}
			{:else}Workers AI · no sources cited{/if}
		</span>
		{#if grounding?.sent}
			<span class="px-gutter-sm py-0.5 rounded-sm bg-tertiary-container text-on-tertiary-container font-label text-label-sm">Answer sent</span>
		{/if}
	</div>

	<p class="font-body text-body-md text-on-surface text-pretty whitespace-pre-wrap">
		{#each pieces as piece}{#if piece.kind === "cite"}{@render cite(piece.id)}{:else}{piece.text}{/if}{/each}
		{#if streaming && !grounding && !text}<span class="text-on-surface-variant">…</span>{/if}
	</p>

	{#if streaming && !grounding && text}
		<p class="font-label text-label-sm text-on-surface-variant">Draft. Citations are checked when the reply finishes.</p>
	{/if}

	{#if dropped.length}
		<p class="font-label text-label-sm text-on-surface-variant">
			Removed {dropped.length} citation{dropped.length === 1 ? "" : "s"} the retrieval never returned: <span class="font-mono text-mono-sm">{dropped.join(", ")}</span>
		</p>
	{/if}

	{#if grounding && grounding.sources.length}
		<section aria-label="Evidence" class="rounded-sm border border-outline-variant bg-surface-container-low overflow-hidden flex flex-col">
			<h3 class="px-gutter-md py-gutter-sm border-b border-outline-variant font-label text-label-sm text-on-surface-variant">Evidence</h3>
			<ul class="divide-y divide-outline-variant">
				{#each grounding.sources as source, i (source.id)}
					<li class="px-gutter-md py-gutter-sm flex flex-col gap-gutter-xs">
						<div class="flex flex-wrap items-center gap-gutter-xs">
							<span class="font-mono text-mono-sm text-on-surface-variant tabular-nums">{i + 1}</span>
							<Icon name={icons[source.kind]} class="text-tertiary" size={16} />
							<button type="button" onclick={() => onopen(source.id)} aria-haspopup="dialog" title="Open {source.id}" class="{chip} text-on-surface underline underline-offset-4 hover:border-primary focus-visible:ring-2 focus-visible:ring-primary focus-visible:outline-none transition-colors duration-state-change ease-out">{shortId(source.id)}</button>
							<span class="font-label text-label-sm text-on-surface-variant">{source.kind}</span>
							<span class="font-title text-title-sm text-on-surface">{source.title}</span>
						</div>
						<p class="font-mono text-mono-sm text-on-surface-variant text-pretty line-clamp-3"><Highlight text={source.snippet} /></p>
					</li>
				{/each}
			</ul>
		</section>
	{/if}
</article>
