<script lang="ts">
	import Icon from "#lib/components/Icon.svelte";
	import type { KnownError } from "#lib/types.ts";
	import { actionLabel, stamp, successRate } from "#lib/kedb/format.ts";
	import TemplateText from "#lib/kedb/TemplateText.svelte";
	import { live } from "#lib/live.svelte.ts";
	import { POISONED_ACTION } from "#lib/types.ts";

	let { ke, onpostmortem }: { ke: KnownError; onpostmortem: () => void } = $props();

	const rate = $derived(successRate(ke));
</script>

<div class="bg-surface-container-low border-t border-outline-variant p-gutter-lg md:px-gutter-xl flex flex-col gap-gutter-lg animate-smooth-reveal">
	<div class="flex flex-col gap-gutter-sm">
		<span class="font-label text-label-sm text-on-surface-variant">LOG TEMPLATES ({ke.templates.length})</span>
		<div class="flex flex-col gap-gutter-xs p-gutter-md rounded bg-surface-container border border-outline-variant">
			{#each ke.templates as template (template)}
				<TemplateText {template} />
			{:else}
				<p class="font-body text-body-md text-on-surface-variant">This entry has no templates.</p>
			{/each}
		</div>
		<p class="font-body text-body-md text-on-surface-variant text-pretty">
			WARN and ERROR lines with timestamps, IPs, service names and numbers masked as <span class="font-mono text-mono-sm">&lt;*&gt;</span>. A new incident matches when its template set overlaps these enough.
		</p>
	</div>

	<div class="grid grid-cols-2 md:grid-cols-4 gap-gutter-sm">
		<div class="p-gutter-sm rounded bg-surface-container border border-outline-variant">
			<span class="block font-label text-label-sm text-tertiary">Verified fixes</span>
			<span class="font-mono text-mono-md text-on-surface tabular-nums">{ke.verifiedCount}</span>
		</div>
		<div class="p-gutter-sm rounded bg-surface-container border border-outline-variant">
			<span class="block font-label text-label-sm text-error">Failed fixes</span>
			<span class="font-mono text-mono-md text-on-surface tabular-nums">{ke.failedCount}</span>
		</div>
		<div class="p-gutter-sm rounded bg-surface-container border border-outline-variant">
			<span class="block font-label text-label-sm text-on-surface-variant">Success rate</span>
			<span class="font-mono text-mono-md text-on-surface tabular-nums">{rate === null ? "–" : `${Math.round(rate * 100)}%`}</span>
		</div>
		<div class="p-gutter-sm rounded bg-surface-container border border-outline-variant">
			<span class="block font-label text-label-sm text-on-surface-variant">Status</span>
			<span class="font-mono text-mono-md text-on-surface">{ke.status}</span>
		</div>
	</div>

	<dl class="grid grid-cols-1 md:grid-cols-[auto_1fr] gap-x-gutter-xl gap-y-gutter-xs font-body text-body-md">
		<dt class="font-label text-label-sm text-on-surface-variant md:pt-1">ACTION</dt>
		<dd class="text-on-surface"><span class="font-mono text-mono-sm">{ke.actionId}</span>: {actionLabel(ke.actionId)}</dd>
		<dt class="font-label text-label-sm text-on-surface-variant md:pt-1">FIRST SEEN</dt>
		<dd class="font-mono text-mono-sm text-on-surface tabular-nums">{stamp(ke.createdAtMs)}</dd>
		<dt class="font-label text-label-sm text-on-surface-variant md:pt-1">LAST UPDATED</dt>
		<dd class="font-mono text-mono-sm text-on-surface tabular-nums">{stamp(ke.updatedAtMs)}</dd>
	</dl>
	<p class="font-body text-body-md text-on-surface-variant text-pretty">
		Verified counts runs whose logs stayed clean after this entry's fix. Failed counts fast-path runs where errors continued; the first one demotes the entry.
	</p>

	<div class="flex flex-wrap items-center gap-gutter-sm">
		<button
			type="button"
			onclick={onpostmortem}
			class="inline-flex items-center gap-gutter-xs px-gutter-md py-gutter-sm rounded bg-surface-container text-on-surface border border-outline-variant hover:border-primary active:translate-y-px focus-visible:outline-2 focus-visible:outline-primary transition-colors duration-state-change ease-out"
		>
			<Icon name="description" size={16} />
			<span class="font-label text-label-lg">Postmortem</span>
		</button>
		{#if ke.status === "active" && ke.actionId !== POISONED_ACTION}
			<button
				type="button"
				disabled={live.busy}
				onclick={() => live.poisonKnownError(ke.id)}
				title="Point this entry at {POISONED_ACTION}, which cannot fix it, to rehearse a stale known error"
				class="inline-flex items-center gap-gutter-xs px-gutter-md py-gutter-sm rounded bg-surface-container text-error border border-outline-variant hover:border-error active:translate-y-px disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-primary transition-colors duration-state-change ease-out"
			>
				<Icon name="bolt" size={16} />
				<span class="font-label text-label-lg">Poison entry</span>
			</button>
		{/if}
	</div>
</div>
