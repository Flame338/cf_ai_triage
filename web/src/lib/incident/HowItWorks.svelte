<script lang="ts">
	import Icon from "#lib/components/Icon.svelte";
	import { Popover, PopoverContent, PopoverDescription, PopoverTitle, PopoverTrigger } from "@ui-sdk/svelte/popover";

	const STEPS = [
		{ title: "1 · Inject a failure", text: "Break the checkout API with a bad config, a poisoned cache, an upstream outage or a silent pricing bug." },
		{ title: "2 · Remediate", text: "Triage looks for the same errors in its Known Error Database. If there is no match, it searches runbooks and asks Llama 3.3 for a diagnosis. Risky fixes wait for your approval. With the kill switch on, every fix does." },
		{ title: "3 · Verify", text: "Triage waits 30 s, then sends new requests and checks their HTTP status and prices. A verified fix is saved as a known error, so the same failure skips search and the model next time." },
	];
</script>

<div class="flex flex-wrap items-center gap-x-gutter-sm gap-y-gutter-xs font-body text-body-md text-on-surface-variant">
	<span class="text-pretty">Break the checkout API, then have Triage diagnose and fix it.</span>
	<Popover>
		<PopoverTrigger class="inline-flex items-center gap-gutter-xs font-label text-label-lg text-on-surface underline decoration-outline-variant underline-offset-4 hover:decoration-primary rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
			<Icon name="help" size={16} />How it works
		</PopoverTrigger>
		<PopoverContent class="m-0 w-[min(28rem,calc(100vw-2rem))] p-gutter-lg rounded-md bg-surface-container border border-outline-variant shadow-lg flex flex-col gap-gutter-md">
			<PopoverTitle class="font-title text-title-sm text-on-surface">How Triage works</PopoverTitle>
			<PopoverDescription class="font-body text-body-md text-on-surface-variant text-pretty">Nothing you do here affects other visitors. Reset Sandbox returns yours to healthy.</PopoverDescription>
			<ol class="flex flex-col gap-gutter-sm">
				{#each STEPS as step (step.title)}
					<li class="flex flex-col gap-gutter-xs">
						<span class="font-label text-label-lg text-on-surface">{step.title}</span>
						<span class="font-body text-body-md text-on-surface-variant text-pretty">{step.text}</span>
					</li>
				{/each}
			</ol>
			<a href="https://github.com/Flame338/cf_ai_triage" target="_blank" rel="noopener" class="font-label text-label-lg text-on-surface underline decoration-outline-variant underline-offset-4 hover:decoration-primary rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">Source code and prompt history on GitHub</a>
		</PopoverContent>
	</Popover>
</div>
