<script lang="ts">
	import { api, ApiError } from "#lib/api.ts";
	import PostmortemDrawer from "#lib/components/PostmortemDrawer.svelte";
	import type { Document } from "#lib/types.ts";

	/** Opens one document by id (the `?doc=` link chat citations use) with its full body. */
	let { id, onclose }: { id: string | null; onclose: () => void } = $props();

	type Loaded = { state: "loading" } | { state: "found"; doc: Document } | { state: "missing" } | { state: "error"; message: string };
	let loaded = $state<Loaded>({ state: "loading" });

	$effect(() => {
		const target = id;
		if (target === null) return;
		loaded = { state: "loading" };
		let stale = false;
		api.document(target).then(
			(doc) => {
				if (!stale) loaded = { state: "found", doc };
			},
			(e: unknown) => {
				if (stale) return;
				loaded = e instanceof ApiError && e.status === 404 ? { state: "missing" } : { state: "error", message: e instanceof Error ? e.message : "The lookup failed." };
			},
		);
		return () => {
			stale = true;
		};
	});
</script>

<PostmortemDrawer
	open={id !== null}
	label={loaded.state === "found" ? loaded.doc.kind.toUpperCase() : "DOCUMENT"}
	id={id ?? ""}
	title={loaded.state === "found" ? loaded.doc.title : (id ?? "")}
	{onclose}
>
	{#snippet meta()}
		{#if loaded.state === "found"}
			<span class="font-mono text-mono-sm text-on-surface-variant">{loaded.doc.failureType ?? "no failure type"} · {new Date(loaded.doc.createdAtMs).toLocaleString()}</span>
		{/if}
	{/snippet}
	{#if loaded.state === "loading"}
		<p class="font-body text-body-md text-on-surface-variant">Loading {id}…</p>
	{:else if loaded.state === "missing"}
		<p class="font-body text-body-md text-on-surface">No document has the id {id}. It may have been deleted.</p>
	{:else if loaded.state === "error"}
		<p class="p-gutter-md rounded bg-error-container text-on-error-container font-body text-body-md">Lookup failed: {loaded.message}</p>
	{:else}
		<p class="font-body text-body-md text-on-surface text-pretty break-words whitespace-pre-wrap">{loaded.doc.body}</p>
	{/if}
</PostmortemDrawer>
