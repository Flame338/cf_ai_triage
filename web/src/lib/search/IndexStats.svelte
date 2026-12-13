<script lang="ts">
	import { api } from "#lib/api.ts";
	import { live } from "#lib/live.svelte.ts";
	import type { DebugStats } from "#lib/types.ts";

	let open = $state(false);
	let stats = $state<DebugStats | null>(null);
	let error = $state("");

	async function load() {
		try {
			stats = await api.stats();
			error = "";
		} catch (e) {
			error = e instanceof Error ? e.message : String(e);
		}
	}

	// Reload while open, and again whenever the index changes under it.
	$effect(() => {
		live.docCount;
		if (open) void load();
	});
</script>

<details bind:open class="rounded-md bg-surface-container border border-outline-variant">
	<summary class="px-gutter-lg py-gutter-sm cursor-pointer font-label text-label-lg text-on-surface-variant hover:text-on-surface focus-visible:ring-2 focus-visible:ring-primary rounded-md">Index stats</summary>
	<div class="px-gutter-lg pb-gutter-lg font-mono text-mono-sm text-on-surface" aria-live="polite">
		{#if error}
			<p class="text-error">{error}</p>
		{:else if stats}
			<dl class="grid grid-cols-[auto_1fr] gap-x-gutter-lg gap-y-gutter-xs tabular-nums">
				<dt class="text-on-surface-variant">docCount</dt>
				<dd>{stats.docCount} in LuxCore</dd>
				<dt class="text-on-surface-variant">byKind</dt>
				<dd>{Object.entries(stats.byKind).map(([k, n]) => `${k} ${n}`).join(", ")} in SQLite</dd>
				<dt class="text-on-surface-variant">heap</dt>
				<dd>{(stats.heapBytes / 1024 / 1024).toFixed(1)} MiB</dd>
				<dt class="text-on-surface-variant">hydrate</dt>
				<dd>{stats.hydrateMs.toFixed(1)} ms at {stats.hydratedAt}</dd>
			</dl>
		{:else}
			<p class="text-on-surface-variant">Loading…</p>
		{/if}
	</div>
</details>
