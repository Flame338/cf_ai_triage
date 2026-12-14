<script lang="ts">
	import { tick } from "svelte";
	import { page } from "$app/state";
	import { live } from "#lib/live.svelte.ts";
	import type { KnownError, KnownErrorStatus } from "#lib/types.ts";
	import { clock } from "#lib/kedb/format.ts";
	import KedbDetail from "#lib/kedb/KedbDetail.svelte";
	import KedbPostmortem from "#lib/kedb/KedbPostmortem.svelte";
	import StatusBadge from "#lib/kedb/StatusBadge.svelte";

	type Filter = "all" | KnownErrorStatus;

	let filter = $state<Filter>("all");
	let expandedId = $state<string | null>(null);
	let postmortemFor = $state<KnownError | null>(null);
	let confirmingClear = $state(false);

	const counts = $derived.by(() => {
		const tally = new Map<Filter, number>([["all", live.knownErrors.length]]);
		for (const ke of live.knownErrors) tally.set(ke.status, (tally.get(ke.status) ?? 0) + 1);
		return tally;
	});
	const filters = $derived([...counts.keys()]);
	const rows = $derived(filter === "all" ? live.knownErrors : live.knownErrors.filter((ke) => ke.status === filter));

	$effect(() => {
		if (!counts.has(filter)) filter = "all";
	});
	$effect(() => {
		if (confirmingClear && live.knownErrors.length === 0) confirmingClear = false;
	});

	const toggle = (id: string) => (expandedId = expandedId === id ? null : id);

	const target = $derived(page.url.searchParams.get("id") ?? (decodeURIComponent(page.url.hash.slice(1)) || null));
	let handled: string | null = null;
	$effect(() => {
		const id = target;
		if (id === null || id === handled) return;
		const ke = live.knownErrors.find((k) => k.id === id);
		if (!ke) return;
		handled = id;
		filter = "all";
		expandedId = id;
		void tick().then(() => {
			const visible = [...document.querySelectorAll<HTMLElement>("[data-ke]")].find((el) => el.dataset.ke === id && el.offsetParent !== null);
			visible?.scrollIntoView({ block: "center", behavior: "smooth" });
		});
	});

	async function clearAll() {
		if (await live.forgetKnownErrors()) {
			confirmingClear = false;
			expandedId = null;
		}
	}

	const chip = (active: boolean) =>
		active
			? "bg-primary text-on-primary hover:bg-primary-container"
			: "bg-surface-container text-on-surface-variant border border-outline-variant hover:border-primary hover:text-on-surface";
</script>

<svelte:head><title>KEDB · Triage</title></svelte:head>

<div class="flex flex-col gap-gutter-lg">
	<section aria-label="About the Known Error Database" class="flex flex-col gap-gutter-xs">
		<h1 class="font-headline text-headline-md text-on-surface">Known Error Database</h1>
		<p class="font-body text-body-md text-on-surface-variant text-pretty max-w-[80ch]">Every fix that Triage verifies is saved here with the log patterns that identified the failure. When those patterns show up again, Triage applies the saved fix straight away, without searching or calling the model. A saved fix that later fails is demoted, and that failure goes back to a full diagnosis.</p>
	</section>
	<section aria-label="Filter and database controls" class="flex flex-wrap items-center justify-between gap-gutter-md">
		<div class="flex items-center gap-gutter-xs md:gap-gutter-sm overflow-x-auto" role="group" aria-label="KEDB status filter">
			{#each filters as f (f)}
				<button
					type="button"
					aria-pressed={filter === f}
					onclick={() => (filter = f)}
					class={["px-gutter-md py-gutter-xs rounded-full font-label text-label-sm md:text-label-lg tabular-nums shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary transition-colors duration-state-change ease-out", chip(filter === f)]}
				>
					{f} ({counts.get(f)})
				</button>
			{/each}
		</div>
		<div class="flex flex-wrap items-center gap-gutter-md">
			{#if confirmingClear}
				<span role="alert" class="font-body text-body-md text-on-surface">Delete all {live.knownErrors.length} known error{live.knownErrors.length === 1 ? "" : "s"}? The next incident takes the slow path.</span>
				<span class="inline-flex items-center gap-gutter-sm">
					<button
						type="button"
						disabled={live.busy}
						onclick={clearAll}
						class="px-gutter-md py-gutter-xs rounded bg-error text-on-error font-label text-label-lg disabled:cursor-wait active:translate-y-px focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary">Delete all</button
					>
					<button type="button" onclick={() => (confirmingClear = false)} class="px-gutter-md py-gutter-xs rounded border border-outline-variant font-label text-label-lg hover:border-primary focus-visible:outline-2 focus-visible:outline-primary"
						>Cancel</button
					>
				</span>
			{:else}
				<span class="hidden md:inline font-body text-body-md text-on-surface-variant">Deletes every known error; the next incident takes the slow path.</span>
				<button
					type="button"
					disabled={live.knownErrors.length === 0 || live.busy}
					onclick={() => (confirmingClear = true)}
					class="inline-flex items-center gap-gutter-xs px-gutter-md py-gutter-xs rounded bg-surface-container text-error border border-error hover:bg-error-container active:translate-y-px disabled:opacity-40 disabled:pointer-events-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary transition-colors duration-state-change ease-out shrink-0"
				>
					<span class="material-symbols-outlined text-[16px]" aria-hidden="true">block</span>
					<span class="font-label text-label-lg">Clear KEDB</span>
				</button>
			{/if}
		</div>
	</section>

	{#if live.knownErrors.length === 0}
		<section class="rounded-md bg-surface-container border border-outline-variant p-gutter-xl flex flex-col gap-gutter-xs animate-smooth-reveal">
			<h2 class="font-headline text-headline-md text-on-surface">No known errors yet</h2>
			<p class="font-body text-body-md text-on-surface-variant text-pretty">Break something on the Incident page and remediate it. Once the fix is verified it appears here, and the next time that failure happens Triage takes the fast path.</p>
		</section>
	{:else}
		<section aria-label="Known Error Database" class="hidden md:block rounded-md bg-surface-container border border-outline-variant overflow-hidden">
			<div class="grid grid-cols-12 gap-gutter-md px-gutter-xl py-gutter-md bg-surface-container-low border-b border-outline-variant">
				<div class="col-span-2 font-label text-label-sm text-on-surface-variant">KNOWN ERROR ID</div>
				<div class="col-span-2 font-label text-label-sm text-on-surface-variant">FAILURE TYPE</div>
				<div class="col-span-2 font-label text-label-sm text-on-surface-variant">ACTION</div>
				<div class="col-span-1 font-label text-label-sm text-on-surface-variant">STATUS</div>
				<div class="col-span-2 font-label text-label-sm text-on-surface-variant">VERIFIED / FAILED</div>
				<div class="col-span-1 font-label text-label-sm text-on-surface-variant">UPDATED</div>
				<div class="col-span-2 font-label text-label-sm text-on-surface-variant text-right">TEMPLATES</div>
			</div>
			<div class="divide-y divide-outline-variant">
				{#each rows as ke (ke.id)}
					{@const open = expandedId === ke.id}
					<div data-ke={ke.id} class="scroll-mt-24">
						<div class={["grid grid-cols-12 gap-gutter-md items-center px-gutter-xl", open && "bg-surface-container-low"]}>
							<button
								type="button"
								aria-expanded={open}
								aria-controls="ke-detail-{ke.id}"
								onclick={() => toggle(ke.id)}
								class="col-span-10 grid grid-cols-10 gap-gutter-md items-center py-gutter-md text-left hover:bg-surface-container-low focus-visible:outline-2 focus-visible:outline-primary transition-colors duration-state-change ease-out"
							>
								<span class="col-span-2 font-mono text-mono-sm text-on-surface truncate" title={ke.id}>{ke.id}</span>
								<span class="col-span-2 font-mono text-mono-sm text-on-surface truncate">{ke.failureType ?? "–"}</span>
								<span class="col-span-2 font-mono text-mono-sm text-on-surface-variant truncate" title={ke.actionId}>{ke.actionId}</span>
								<span class="col-span-1"><StatusBadge status={ke.status} /></span>
								<span class="col-span-2 font-mono text-mono-sm tabular-nums"><span class="text-tertiary">{ke.verifiedCount}</span> / <span class="text-error">{ke.failedCount}</span></span>
								<span class="col-span-1 font-mono text-mono-sm text-on-surface-variant tabular-nums">{clock(ke.updatedAtMs)}</span>
							</button>
							<div class="col-span-2 flex items-center justify-end gap-gutter-sm">
								<span class="font-mono text-mono-sm text-on-surface-variant tabular-nums">{ke.templates.length}</span>
								<button
									type="button"
									onclick={() => (postmortemFor = ke)}
									class="inline-flex items-center gap-gutter-xs font-label text-label-sm text-on-surface underline underline-offset-4 hover:text-primary focus-visible:outline-2 focus-visible:outline-primary"
								>
									<span class="material-symbols-outlined text-[15px]" aria-hidden="true">description</span>
									<span>postmortem</span>
								</button>
							</div>
						</div>
						{#if open}
							<div id="ke-detail-{ke.id}"><KedbDetail {ke} onpostmortem={() => (postmortemFor = ke)} /></div>
						{/if}
					</div>
				{:else}
					<p class="px-gutter-xl py-gutter-lg font-body text-body-md text-on-surface-variant">No {filter} known errors.</p>
				{/each}
			</div>
		</section>

		<section aria-label="Known Error Database" class="md:hidden flex flex-col gap-gutter-sm">
			{#each rows as ke (ke.id)}
				{@const open = expandedId === ke.id}
				<article data-ke={ke.id} class="rounded-md bg-surface-container border border-outline-variant overflow-hidden scroll-mt-20">
					<button
						type="button"
						aria-expanded={open}
						aria-controls="ke-card-{ke.id}"
						onclick={() => toggle(ke.id)}
						class="w-full p-gutter-lg flex flex-col gap-gutter-xs text-left focus-visible:outline-2 focus-visible:outline-primary"
					>
						<span class="flex items-center justify-between gap-gutter-sm">
							<span class="font-mono text-mono-md text-on-surface truncate">{ke.failureType ?? "unknown failure"}</span>
							<StatusBadge status={ke.status} />
						</span>
						<span class="font-mono text-mono-sm text-on-surface-variant truncate">{ke.id}</span>
						<span class="flex items-center justify-between gap-gutter-sm">
							<span class="font-mono text-mono-sm text-on-surface-variant truncate">{ke.actionId}</span>
							<span class="font-label text-label-sm text-on-surface-variant tabular-nums shrink-0">{ke.verifiedCount} verified · {ke.failedCount} failed · {clock(ke.updatedAtMs)}</span>
						</span>
					</button>
					{#if open}
						<div id="ke-card-{ke.id}" class="border-t border-outline-variant"><KedbDetail {ke} onpostmortem={() => (postmortemFor = ke)} /></div>
					{/if}
				</article>
			{:else}
				<p class="font-body text-body-md text-on-surface-variant">No {filter} known errors.</p>
			{/each}
		</section>
	{/if}
</div>

<KedbPostmortem ke={postmortemFor} onclose={() => (postmortemFor = null)} />
