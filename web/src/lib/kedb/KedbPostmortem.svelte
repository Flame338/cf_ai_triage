<script lang="ts">
	import { api } from "#lib/api.ts";
	import { live } from "#lib/live.svelte.ts";
	import { ApiError } from "#lib/api.ts";
	import type { Document, KnownError } from "#lib/types.ts";
	import { ownPostmortemId } from "#lib/kedb/format.ts";
	import PostmortemDrawer from "#lib/components/PostmortemDrawer.svelte";

	let { ke, onclose }: { ke: KnownError | null; onclose: () => void } = $props();

	type Loaded = { state: "loading" } | { state: "found"; doc: Document } | { state: "none" } | { state: "error"; message: string };
	let loaded = $state<Loaded>({ state: "loading" });
	let confirming = $state(false);
	let deleted = $state(false);

	const wanted = $derived(ke === null ? null : ownPostmortemId(ke));
	
	// Reload whenever a different known error is opened.
	$effect(() => {
		const target = ke;
		const id = wanted;
		confirming = false;
		deleted = false;
		if (target === null) return;
		loaded = { state: "loading" };
		let stale = false;
		void (async () => {
			if (id === null) {
				loaded = { state: "none" };
				return;
			}
			try {
				const doc = await api.document(id);
				if (!stale) loaded = { state: "found", doc };
			} catch (e) {
				if (stale) return;
				loaded = e instanceof ApiError && e.status === 404 ? { state: "none" } : { state: "error", message: e instanceof Error ? e.message : "The lookup failed." };
			}
		})();
		return () => {
			stale = true;
		};
	});

	async function remove(id: string) {
		if (await live.forgetPostmortem(id)) {
			deleted = true;
			confirming = false;
		}
	}

</script>

<PostmortemDrawer open={ke !== null} id={ke?.id ?? ""} title={loaded.state === "found" ? loaded.doc.title : `Postmortem for ${ke?.failureType ?? "this known error"}`} {onclose}>
	{#if loaded.state === "loading"}
		<p class="font-body text-body-md text-on-surface-variant">Looking up the learned postmortem…</p>
	{:else if loaded.state === "error"}
		<p class="p-gutter-md rounded bg-error-container text-on-error-container font-body text-body-md">Search failed: {loaded.message}</p>
	{:else if loaded.state === "none"}
		<p class="p-gutter-md rounded bg-surface-container-low border border-outline-variant font-body text-body-md text-on-surface text-pretty">
			{#if deleted}
				{wanted} was deleted.
			{:else if wanted === null}
				No postmortem is linked to this known error.
			{:else}
				Postmortem {wanted} no longer exists; it was deleted.
			{/if}
		</p>
	{:else}
		<section class="flex flex-col gap-gutter-xs">
			<h3 class="font-label text-label-sm text-on-surface-variant">{deleted ? "DELETED" : "LEARNED POSTMORTEM"} · <span class="font-mono">{loaded.doc.id}</span></h3>
			<p class="p-gutter-md rounded bg-surface-container-low border border-outline-variant font-body text-body-md text-on-surface text-pretty break-words whitespace-pre-wrap">{loaded.doc.body}</p>
			<p class="font-body text-body-md text-on-surface-variant text-pretty">
				Generated from run {loaded.doc.id.slice("pm-learned-".length)} when its fix was verified. The root cause comes from the model or an earlier run and has not been reviewed.
			</p>
		</section>
	{/if}

	{#snippet footer()}
		<div class="flex flex-wrap items-center gap-gutter-md">
			{#if ke?.failureType}
				<a
					href="/search?q={encodeURIComponent(ke.failureType)}&kind=postmortem"
					class="font-label text-label-lg text-on-surface underline underline-offset-4 hover:text-on-surface-variant focus-visible:outline-2 focus-visible:outline-primary transition-colors duration-state-change ease-out"
				>
					Search related postmortems →
				</a>
			{/if}
			{#if loaded.state === "found" && loaded.doc.id.startsWith("pm-learned-") && !deleted}
				{#if confirming}
					<span class="inline-flex items-center gap-gutter-xs">
						<span class="font-label text-label-sm text-on-surface-variant">Delete it for good?</span>
						<button
							type="button"
							disabled={live.busy}
							onclick={() => remove(loaded.state === "found" ? loaded.doc.id : "")}
							class="px-gutter-sm py-gutter-xs rounded bg-error text-on-error font-label text-label-sm disabled:cursor-wait focus-visible:outline-2 focus-visible:outline-primary">Delete</button
						>
						<button type="button" onclick={() => (confirming = false)} class="px-gutter-sm py-gutter-xs rounded border border-outline-variant font-label text-label-sm focus-visible:outline-2 focus-visible:outline-primary">Keep</button>
					</span>
				{:else}
					<button
						type="button"
						onclick={() => (confirming = true)}
						class="px-gutter-sm py-gutter-xs rounded bg-surface-container text-error border border-error hover:bg-error-container font-label text-label-sm focus-visible:outline-2 focus-visible:outline-primary transition-colors duration-state-change ease-out">Delete postmortem</button
					>
				{/if}
			{/if}
		</div>
	{/snippet}
</PostmortemDrawer>
