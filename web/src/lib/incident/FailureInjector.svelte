<script lang="ts">
	import { live } from "#lib/live.svelte.ts";
	import { intro, INTRO_TRIGGER_ID } from "./intro.svelte.ts";
	import { FAILURE_TYPES, type FailureType } from "#lib/types.ts";

	const TITLES: Record<FailureType, string> = {
		db_pool_exhaustion: "DB pool exhaustion",
		upstream_502_cascade: "Upstream 502 cascade",
		oom_memory_leak: "OOM memory leak",
		bad_config_deploy: "Break the real app",
	};
	const REAL = "bad_config_deploy";

	const canInject = $derived(!live.busy && live.health?.status === "HEALTHY");
	const active = $derived(live.health && live.health.status !== "HEALTHY" ? live.health.failureType : null);
	const hint = "Reset the demo before injecting another failure";
</script>

<section aria-label="Inject a failure" class="p-gutter-lg rounded-md bg-surface-container border border-outline-variant flex flex-col gap-gutter-md">
	<div class="flex items-center justify-between gap-gutter-sm">
		<h1 class="font-label text-label-lg text-on-surface"><span class="max-md:hidden">1 · Inject a failure</span><span class="md:hidden">1 · Inject failure</span></h1>
		<button id={INTRO_TRIGGER_ID} type="button" aria-expanded={intro.open} aria-controls="intro" onclick={() => intro.toggle()} class="inline-flex items-center gap-gutter-xs font-label text-label-sm text-on-surface-variant hover:text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded">
			<span class="material-symbols-outlined text-[16px]" aria-hidden="true">help</span>How this works
		</button>
	</div>
	<div class="flex flex-col gap-gutter-sm max-md:hidden">
		{#each FAILURE_TYPES as failureType (failureType)}
			{@const isActive = active === failureType}
			<button
				type="button"
				disabled={!canInject}
				aria-pressed={isActive}
				title={canInject ? `Inject ${failureType}` : hint}
				onclick={() => live.inject(failureType)}
				class={[
					"w-full p-gutter-md rounded border text-left flex items-center justify-between gap-gutter-sm transition-colors duration-state-change ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:cursor-not-allowed",
					isActive ? "bg-surface-container-low border-primary" : "bg-surface-container border-outline-variant",
					canInject && "hover:border-primary hover:bg-surface-container-low",
					!canInject && !isActive && "opacity-60",
				]}
			>
				<span class="flex flex-col">
					<span class="font-title text-title-sm text-on-surface">{TITLES[failureType]}</span>
					<span class="font-mono text-mono-sm text-on-surface-variant">{failureType}</span>
				</span>
				{#if isActive}
					<span class="px-gutter-sm py-gutter-xs rounded-sm bg-error-container text-on-error-container font-label text-label-sm shrink-0">Active</span>
				{:else}
					<span class="material-symbols-outlined text-[18px] text-on-surface-variant" aria-hidden="true">play_circle</span>
				{/if}
			</button>
		{/each}
	</div>
	<div class="md:hidden flex items-center gap-gutter-xs overflow-x-auto pb-gutter-xs">
		{#each FAILURE_TYPES as failureType (failureType)}
			{@const isActive = active === failureType}
			<button
				type="button"
				disabled={!canInject}
				aria-pressed={isActive}
				onclick={() => live.inject(failureType)}
				class={[
					"px-gutter-md py-gutter-xs rounded-full font-mono text-mono-sm shrink-0 transition-colors duration-state-change ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:cursor-not-allowed",
					isActive ? "bg-primary text-on-primary" : "bg-surface-container-low text-on-surface-variant border border-outline-variant",
					!canInject && !isActive && "opacity-60",
				]}>{failureType}</button
			>
		{/each}
	</div>
	<button
		type="button"
		disabled={!canInject}
		aria-pressed={active === REAL}
		title={canInject ? "Push config v2 to the real checkout API Worker and send it 20 requests" : hint}
		onclick={() => live.inject(REAL)}
		class={[
			"w-full p-gutter-md rounded border text-left flex items-center justify-between gap-gutter-sm transition-colors duration-state-change ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:cursor-not-allowed",
			active === REAL ? "bg-surface-container-low border-primary" : "bg-surface-container border-outline-variant",
			canInject && "hover:border-primary hover:bg-surface-container-low",
			!canInject && active !== REAL && "opacity-60",
		]}
	>
		<span class="flex flex-col">
			<span class="font-title text-title-sm text-on-surface">{TITLES[REAL]}</span>
			<span class="font-mono text-mono-sm text-on-surface-variant">{REAL} · a real Worker, real errors</span>
		</span>
		{#if active === REAL}
			<span class="px-gutter-sm py-gutter-xs rounded-sm bg-error-container text-on-error-container font-label text-label-sm shrink-0">Active</span>
		{:else}
			<span class="material-symbols-outlined text-[18px] text-on-surface-variant" aria-hidden="true">bolt</span>
		{/if}
	</button>
	{#if !canInject && !live.busy}<p class="font-body text-body-md text-on-surface-variant md:hidden">{hint}.</p>{/if}
</section>
