<script lang="ts">
	import { onMount, tick } from "svelte";

	const KEY = "triage:intro-hidden";
	let hidden = $state(true);
	let trigger = $state<HTMLButtonElement | null>(null);

	onMount(() => {
		hidden = localStorage.getItem(KEY) === "1";
	});

	async function toggle() {
		hidden = !hidden;
		localStorage.setItem(KEY, hidden ? "1" : "0");
		if (hidden) {
			await tick();
			trigger?.focus();
		}
	}

	const STEPS = [
		{ title: "Break something", text: "Pick a failure in step 1. Three are simulated log bursts. Break the real app pushes a bad config to a real checkout API Worker, which then throws on every request." },
		{ title: "Remediate", text: "Triage reads the errors, searches its runbooks, asks Llama 3.3 for a diagnosis, and checks the proposed fix against its safety policy. A risky fix, or any fix while the kill switch is on, waits for you to approve it." },
		{ title: "Verify and remember", text: "After the fix, Triage watches for new errors. A fix that holds is saved as a known error, so the same failure next time is fixed in milliseconds without the model." },
	];
</script>

{#if hidden}
	<button bind:this={trigger} type="button" aria-expanded="false" onclick={toggle} class="self-start inline-flex items-center gap-gutter-xs font-label text-label-sm text-on-surface-variant hover:text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded">
		<span class="material-symbols-outlined text-[16px]" aria-hidden="true">help</span>How this works
	</button>
{:else}
	<section aria-label="How this works" class="p-gutter-lg rounded-md bg-surface-container-low border border-primary flex flex-col gap-gutter-md animate-snappy-in">
		<div class="flex items-start justify-between gap-gutter-md">
			<div class="flex flex-col gap-gutter-xs">
				<h2 class="font-title text-title-sm text-on-surface">Triage fixes a production incident on its own, and learns from it</h2>
				<p class="font-body text-body-md text-on-surface-variant text-pretty">This sandbox is yours alone. Nothing you do here affects other visitors, and Reset puts it back.</p>
			</div>
			<button type="button" onclick={toggle} aria-label="Hide how this works" class="shrink-0 inline-flex items-center justify-center w-8 h-8 rounded text-on-surface-variant hover:text-on-surface hover:bg-surface-container focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
				<span class="material-symbols-outlined text-[18px]" aria-hidden="true">close</span>
			</button>
		</div>
		<ol class="grid md:grid-cols-3 gap-gutter-md">
			{#each STEPS as step, i (step.title)}
				<li class="flex flex-col gap-gutter-xs">
					<span class="font-label text-label-lg text-on-surface">{i + 1} · {step.title}</span>
					<span class="font-body text-body-md text-on-surface-variant text-pretty">{step.text}</span>
				</li>
			{/each}
		</ol>
	</section>
{/if}
