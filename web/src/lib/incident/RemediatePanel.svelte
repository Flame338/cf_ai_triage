<script lang="ts">
	import { live } from "#lib/live.svelte.ts";
	import type { PostActionScenario } from "#lib/types.ts";

	const SCENARIOS: { value: PostActionScenario; hint: string }[] = [
		{ value: "heals", hint: "Clean logs after the fix; verify passes and the KEDB keeps it." },
		{ value: "persists", hint: "Errors continue; verify fails and the fix is not kept." },
		{ value: "silent", hint: "No logs after the fix; verify is inconclusive and escalates." },
	];

	let scenario = $state<PostActionScenario>("heals");

	const status = $derived(live.health?.status);
	const running = $derived(live.liveRun !== null);
	const disabled = $derived(live.busy || status !== "DEGRADED" || running);
	const hint = $derived(
		status === "HEALTHY" ? "Nothing to fix: inject a failure first." : running ? "A run is in progress." : status === "HEALING" ? "A fix is being verified." : "Starts a Durable Object workflow run. A matched known error applies its fix without a model call.",
	);
</script>

<section aria-label="Remediate incident" class="p-gutter-lg rounded-md bg-surface-container border border-outline-variant flex flex-col gap-gutter-md">
	<h2 class="font-label text-label-lg text-on-surface">2 · Remediate</h2>
	<button
		type="button"
		{disabled}
		onclick={() => live.remediate(scenario)}
		class="w-full inline-flex items-center justify-center gap-gutter-sm px-gutter-lg py-gutter-md rounded bg-primary text-on-primary hover:bg-primary-container active:translate-y-px transition-colors duration-state-change ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:bg-primary disabled:active:translate-y-0"
	>
		<span class="material-symbols-outlined text-[18px]" aria-hidden="true">bolt</span>
		<span class="font-label text-label-lg">Remediate incident</span>
	</button>
	<p class="font-body text-body-md text-on-surface-variant text-pretty">{hint}</p>
	<details class="group rounded border border-outline-variant bg-surface-container-low">
		<summary class="cursor-pointer list-none px-gutter-md py-gutter-sm font-label text-label-sm text-on-surface-variant flex items-center justify-between focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded">
			<span>After the fix, the system <b class="text-on-surface">{scenario}</b></span>
			<span class="material-symbols-outlined text-[18px] transition-transform duration-state-change group-open:rotate-180" aria-hidden="true">expand_more</span>
		</summary>
		<div class="px-gutter-md pb-gutter-md flex flex-col gap-gutter-sm">
			{#each SCENARIOS as s (s.value)}
				<label class="flex items-start gap-gutter-sm cursor-pointer">
					<input type="radio" name="scenario" value={s.value} bind:group={scenario} class="mt-1 accent-primary" />
					<span class="flex flex-col">
						<span class="font-mono text-mono-sm text-on-surface">{s.value}</span>
						<span class="font-body text-body-md text-on-surface-variant text-pretty">{s.hint}</span>
					</span>
				</label>
			{/each}
		</div>
	</details>
</section>
