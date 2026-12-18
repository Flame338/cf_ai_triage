<script lang="ts">
	import Icon from "#lib/components/Icon.svelte";
	import { Tabs, TabsList, TabsPanel, TabsTab } from "@ui-sdk/svelte/tabs";
	import { goto } from "$app/navigation";
	import { page } from "$app/state";
	import { onMount, untrack } from "svelte";
	import { api } from "#lib/api.ts";
	import { live } from "#lib/live.svelte.ts";
	import type { Kind, SearchHit } from "#lib/types.ts";
	import HitCard from "#lib/search/HitCard.svelte";
	import DocumentDrawer from "#lib/components/DocumentDrawer.svelte";
	import IndexStats from "#lib/search/IndexStats.svelte";
	import KnownErrorMatches from "#lib/search/KnownErrorMatches.svelte";
	import PlaygroundPanel from "#lib/search/PlaygroundPanel.svelte";
	import RunbookEditor from "#lib/search/RunbookEditor.svelte";
	import { KIND_CHIPS, MAX_QUERY_LENGTH, QUICK_QUERIES, matchKnownErrors, parseKind } from "#lib/search/text.ts";

	const urlQuery = $derived(page.url.searchParams.get("q")?.trim() ?? "");
	const urlKind = $derived(parseKind(page.url.searchParams.get("kind")));
	const urlDoc = $derived(page.url.searchParams.get("doc"));

	function closeDoc() {
		const url = new URL(page.url.href);
		url.searchParams.delete("doc");
		void goto(url, { replace: true, reset: false });
	}

	let text = $state(page.url.searchParams.get("q") ?? "");
	let input = $state<HTMLInputElement>();
	let hits = $state<SearchHit[]>([]);
	let loading = $state(false);
	let error = $state("");
	let searched = $state<{ query: string; kind: Kind | null } | null>(null);
	let seq = 0;
	let editSeq = 0;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let activeTab = $state<string | null>("runbooks");
	let editRequest = $state<{ id: string; seq: number } | null>(null);
	let refreshKey = $state(0);

	const tabClass = "flex-1 px-gutter-md py-gutter-xs rounded-sm font-label text-label-lg text-on-surface-variant transition-colors duration-state-change ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary data-selected:bg-primary data-selected:text-on-primary";

	const topScore = $derived(hits.reduce((max, h) => Math.max(max, h.score), 0));
	const total = $derived(live.byKind.runbook + live.byKind.postmortem + live.byKind.log);
	const knownMatches = $derived(urlKind === null ? matchKnownErrors(live.knownErrors, urlQuery) : []);

	onMount(() => {
		input?.focus();
		return () => clearTimeout(timer);
	});

	$effect(() => {
		const q = urlQuery;
		if (untrack(() => text.trim()) !== q) text = q;
	});

	$effect(() => {
		live.docCount;
		void run(urlQuery, urlKind);
	});

	async function run(q: string, kind: Kind | null) {
		const mine = ++seq;
		if (!q) {
			hits = [];
			error = "";
			loading = false;
			searched = null;
			return;
		}
		loading = true;
		try {
			const data = await api.search(q, kind, 20);
			if (mine !== seq) return;
			hits = data.results;
			searched = { query: data.query, kind: data.kind };
			error = "";
		} catch (e) {
			if (mine !== seq) return;
			hits = [];
			searched = null;
			error = e instanceof Error ? e.message : String(e);
		} finally {
			if (mine === seq) loading = false;
		}
	}

	function go(q: string, kind: Kind | null) {
		const params = new URLSearchParams();
		const trimmed = q.trim();
		if (trimmed) params.set("q", trimmed);
		if (kind) params.set("kind", kind);
		const qs = params.toString();
		void goto(qs ? `/search?${qs}` : "/search", { replace: true, reset: false });
	}

	function typed() {
		clearTimeout(timer);
		timer = setTimeout(() => go(text, urlKind), 250);
	}

	function submit(event: SubmitEvent) {
		event.preventDefault();
		clearTimeout(timer);
		go(text, urlKind);
		input?.focus();
	}

	function pick(q: string) {
		text = q;
		clearTimeout(timer);
		go(q, urlKind);
		input?.focus();
	}

	async function forget(id: string) {
		if (!confirm(`Delete learned postmortem ${id}? It leaves SQLite and the search index.`)) return;
		if (await live.forgetPostmortem(id)) await run(urlQuery, urlKind);
	}

	function editCustomRunbook(id: string) {
		activeTab = "runbooks";
		editRequest = { id, seq: ++editSeq };
	}

	async function deleteCustomRunbook(id: string) {
		await api.deleteRunbook(id);
		refreshKey++;
		await live.loadAll();
		await run(urlQuery, urlKind);
	}

	async function handleRunbooksChanged() {
		await run(urlQuery, urlKind);
	}

	function count(kind: Kind | null): number {
		return kind === null ? total : live.byKind[kind];
	}

	const summary = $derived.by(() => {
		if (error) return error;
		if (!urlQuery) return "Type a query to search runbooks, postmortems and logs.";
		if (loading && !searched) return `Searching for “${urlQuery}”${urlKind ? ` in ${urlKind}` : ""}…`;
		if (!searched) return "";
		const n = hits.length;
		return `${n} result${n === 1 ? "" : "s"} for “${searched.query}”${searched.kind ? ` in ${searched.kind}` : ""}`;
	});
</script>

<svelte:head><title>Search · Triage</title></svelte:head>

<div class="flex flex-col gap-gutter-lg">
	<section aria-label="Full-text search" class="p-gutter-lg rounded-md bg-surface-container border border-outline-variant flex flex-col gap-gutter-md">
		<div class="flex flex-wrap items-center justify-between gap-gutter-sm">
			<h1 class="font-headline text-headline-md text-on-surface">Search runbooks, postmortems and logs</h1>
			<span class="hidden md:inline font-mono text-mono-sm text-on-surface-variant tabular-nums">LuxCore · BM25 full-text · {live.docCount} documents</span>
		</div>
		<form onsubmit={submit} role="search" class="flex flex-col sm:flex-row items-stretch sm:items-center gap-gutter-sm">
			<div class="relative flex-1">
				<Icon name="search" class="text-on-surface-variant absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" size={18} />
				<input bind:this={input} bind:value={text} oninput={typed} type="search" maxlength={MAX_QUERY_LENGTH} placeholder="timeout acquiring connection" aria-label="Search runbooks, postmortems and logs" class="w-full pl-9 pr-3 py-gutter-sm rounded bg-surface-container-low text-on-surface placeholder:text-outline border border-outline-variant font-mono text-mono-sm md:text-mono-md focus:outline-none focus:border-primary focus-visible:ring-2 focus-visible:ring-primary transition-colors duration-state-change ease-out" />
			</div>
			<button type="submit" class="hidden sm:block px-gutter-lg py-gutter-sm rounded bg-primary text-on-primary font-label text-label-lg hover:bg-primary-container active:translate-y-px focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 transition-colors duration-state-change ease-out shrink-0">Search</button>
		</form>
		<div class="hidden md:flex flex-wrap items-center gap-gutter-xs">
			<span class="font-label text-label-sm text-on-surface-variant mr-gutter-xs">Try:</span>
			{#each QUICK_QUERIES as q (q)}
				<button type="button" onclick={() => pick(q)} class="px-gutter-sm py-gutter-xs rounded-sm bg-surface-container-low border border-outline-variant hover:border-primary hover:text-on-surface focus-visible:ring-2 focus-visible:ring-primary transition-colors duration-state-change ease-out font-mono text-mono-sm text-on-surface-variant">{q}</button>
			{/each}
		</div>
	</section>

	<section aria-label="Result filters" class="flex flex-wrap items-center justify-between gap-gutter-md">
		<div class="flex items-center gap-gutter-xs md:gap-gutter-sm overflow-x-auto">
			{#each KIND_CHIPS as chip (chip.label)}
				{@const active = urlKind === chip.kind}
				<button type="button" aria-pressed={active} onclick={() => go(text, chip.kind)} class="px-gutter-md py-gutter-xs rounded-full font-label text-label-sm md:text-label-lg tabular-nums shrink-0 focus-visible:ring-2 focus-visible:ring-primary transition-colors duration-state-change ease-out {active ? 'bg-primary text-on-primary hover:bg-primary-container' : 'bg-surface-container text-on-surface-variant border border-outline-variant hover:border-primary hover:text-on-surface'}">{chip.label} ({count(chip.kind)})</button>
			{/each}
		</div>
		<p aria-live="polite" class="min-w-0 wrap-anywhere font-mono text-mono-sm {error ? 'text-error' : 'text-on-surface-variant'}">{summary}</p>
	</section>

	<section aria-label="Search results" aria-busy={loading} class="flex flex-col gap-gutter-md {loading && searched ? 'opacity-60' : ''} transition-opacity duration-state-change ease-out">
		<KnownErrorMatches matches={knownMatches} />
		{#each hits as hit (hit.id)}
			<HitCard {hit} {topScore} onforget={forget} onedit={editCustomRunbook} ondeleteRunbook={deleteCustomRunbook} />
		{:else}
			{#if !loading && !error && urlQuery && searched && knownMatches.length === 0}
				<div class="p-gutter-xl rounded-md bg-surface-container border border-dashed border-outline-variant text-center flex flex-col gap-gutter-xs">
					<p class="font-title text-title-sm text-on-surface wrap-anywhere">No matches for “{searched.query}”</p>
					<p class="font-body text-body-md text-on-surface-variant">Try fewer or different words{urlKind ? ", or switch the filter back to all" : ""}.</p>
				</div>
			{:else if !urlQuery}
				<div class="p-gutter-xl rounded-md bg-surface-container border border-dashed border-outline-variant text-center flex flex-col gap-gutter-xs">
					<p class="font-title text-title-sm text-on-surface">Search the corpus</p>
					<p class="font-body text-body-md text-on-surface-variant">Match words from log lines, runbook steps or postmortems. Known errors that fit your words appear above the results.</p>
				</div>
			{/if}
		{/each}
	</section>

	<Tabs bind:value={activeTab} class="flex flex-col gap-gutter-md">
		<TabsList aria-label="Runbook editor and incident playground" class="flex gap-gutter-xs p-gutter-xs rounded bg-surface-container border border-outline-variant">
			<TabsTab value="runbooks" class={tabClass}>Custom runbooks</TabsTab>
			<TabsTab value="playground" class={tabClass}>Incident playground</TabsTab>
		</TabsList>
		<TabsPanel value="runbooks">
			<RunbookEditor onchanged={handleRunbooksChanged} {editRequest} {refreshKey} />
		</TabsPanel>
		<TabsPanel value="playground">
			<PlaygroundPanel />
		</TabsPanel>
	</Tabs>

	<IndexStats />
</div>

<DocumentDrawer id={urlDoc} onclose={closeDoc} />
