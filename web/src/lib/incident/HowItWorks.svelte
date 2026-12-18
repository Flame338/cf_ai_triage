<script lang="ts">
	import Icon from "#lib/components/Icon.svelte";
	import { Popover, PopoverContent, PopoverDescription, PopoverTitle, PopoverTrigger } from "@ui-sdk/svelte/popover";

	const STEPS = [
		{ title: "1 · Inject a failure", text: "Pick one of four live failure modes on the checkout API Worker: bad config, poisoned cache, upstream discounts outage, or silent negative totals." },
		{ title: "2 · Remediate", text: "Triage reads the errors, checks its Known Error Database, or searches runbooks and asks Llama 3.3 for a diagnosis. Risky fixes—or anything while the kill switch is on—wait for your approval." },
		{ title: "3 · Verify and remember", text: "Triage waits 30 s, then sends fresh traffic and checks both HTTP status and pricing invariants. A verified fix becomes a known error, so the same failure skips search and the model next time." },
	];
</script>

<div class="flex flex-wrap items-center gap-x-gutter-sm gap-y-gutter-xs font-body text-body-md text-on-surface-variant">
	<span class="text-pretty">Triage fixes a production incident on its own, and learns from it.</span>
	<Popover>
		<PopoverTrigger class="inline-flex items-center gap-gutter-xs font-label text-label-lg text-on-surface underline decoration-outline-variant underline-offset-4 hover:decoration-primary rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
			<Icon name="help" size={16} />How it works
		</PopoverTrigger>
		<PopoverContent class="m-0 w-[min(28rem,calc(100vw-2rem))] p-gutter-lg rounded-md bg-surface-container border border-outline-variant shadow-lg flex flex-col gap-gutter-md">
			<PopoverTitle class="font-title text-title-sm text-on-surface">How Triage works</PopoverTitle>
			<PopoverDescription class="font-body text-body-md text-on-surface-variant text-pretty">This sandbox is yours alone. Nothing you do here affects other visitors, and Reset Sandbox puts it back.</PopoverDescription>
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
