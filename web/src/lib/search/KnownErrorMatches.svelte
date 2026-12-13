<script lang="ts">
	import type { KnownError } from "#lib/types.ts";
	import { shortId } from "./text.ts";

	let { matches }: { matches: KnownError[] } = $props();
</script>

{#if matches.length > 0}
	<section aria-label="Known errors" class="flex flex-col gap-gutter-sm">
		<h2 class="font-label text-label-lg text-on-surface-variant">Known errors ({matches.length})</h2>
		{#each matches as ke (ke.id)}
			<article class="p-gutter-lg rounded-md bg-surface-container border border-outline-variant hover:border-primary transition-colors duration-state-change ease-out flex flex-col gap-gutter-sm">
				<div class="flex flex-wrap items-center justify-between gap-gutter-sm">
					<span class="px-gutter-sm py-gutter-xs rounded-sm bg-tertiary-container text-on-tertiary-container font-label text-label-sm">KEDB</span>
					<span class="font-mono text-mono-sm text-on-surface-variant tabular-nums">{ke.status} · {ke.verifiedCount} verified · {ke.failedCount} failed</span>
				</div>
				<h3 class="font-mono text-mono-md text-on-surface">{ke.failureType ?? "unclassified"} <span class="text-on-surface-variant">→ {ke.actionId}</span></h3>
				{#if ke.templates[0]}
					<p class="p-gutter-sm rounded bg-surface-container-low border border-outline-variant font-mono text-mono-sm text-on-surface text-balance">{ke.templates[0]}</p>
				{/if}
				<a href="/kedb?id={encodeURIComponent(ke.id)}" title={ke.id} class="font-label text-label-lg text-on-surface underline hover:text-primary focus-visible:ring-2 focus-visible:ring-primary rounded-sm transition-colors duration-state-change ease-out w-fit">Open {shortId(ke.id)} in KEDB →</a>
			</article>
		{/each}
	</section>
{/if}
