<script lang="ts">
	import { onMount } from "svelte";
	import { intro } from "./intro.svelte.ts";

	onMount(() => intro.load());

	const STEPS = [
		{ title: "1 · Inject a failure", text: "Three failures are simulated log bursts. Break the real app pushes a bad config to a real checkout API Worker, which then throws on every request." },
		{ title: "2 · Remediate", text: "Triage reads the errors, searches its runbooks, asks Llama 3.3 for a diagnosis and checks the fix against its policy. A risky fix, or any fix while the kill switch is on, waits for your approval." },
		{ title: "3 · Verify and remember", text: "Triage watches for new errors after the fix. A fix that holds becomes a known error, so the same failure next time is fixed in milliseconds without the model." },
	];
</script>

{#if intro.open}
	<section id="intro" aria-label="How this works" class="p-gutter-lg rounded-md bg-surface-container border border-outline-variant flex flex-col gap-gutter-md animate-snappy-in">
		<div class="flex items-start justify-between gap-gutter-md">
			<div class="flex flex-col gap-gutter-xs">
				<h2 class="font-title text-title-sm text-on-surface">Triage fixes a production incident on its own, and learns from it</h2>
				<p class="font-body text-body-md text-on-surface-variant text-pretty">This sandbox is yours alone. Nothing you do here affects other visitors, and Reset puts it back.</p>
			</div>
			<button type="button" onclick={() => intro.toggle()} aria-label="Hide how this works" class="shrink-0 inline-flex items-center justify-center w-8 h-8 rounded text-on-surface-variant hover:text-on-surface hover:bg-surface-container-high focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
				<span class="material-symbols-outlined text-[18px]" aria-hidden="true">close</span>
			</button>
		</div>
		<ol class="grid md:grid-cols-3 gap-gutter-md">
			{#each STEPS as step (step.title)}
				<li class="p-gutter-md rounded border border-outline-variant bg-surface-container-low flex flex-col gap-gutter-xs">
					<span class="font-label text-label-lg text-on-surface">{step.title}</span>
					<span class="font-body text-body-md text-on-surface-variant text-pretty">{step.text}</span>
				</li>
			{/each}
		</ol>
	</section>
{/if}
