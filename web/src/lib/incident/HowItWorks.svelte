<script lang="ts">
	import Icon from "#lib/components/Icon.svelte";
	import { Popover, PopoverContent, PopoverDescription, PopoverTitle, PopoverTrigger } from "@ui-sdk/svelte/popover";

	const STEPS = [
		{ title: "1 · Inject a failure", text: "Three failures are simulated log bursts. Real app pushes a bad config to a real checkout API Worker, which then throws on every request." },
		{ title: "2 · Remediate", text: "Triage reads the errors, searches its runbooks, asks Llama 3.3 for a diagnosis and checks the fix against its policy. A risky fix, or any fix while the kill switch is on, waits for your approval." },
		{ title: "3 · Verify and remember", text: "Triage waits 30 s, then checks for new errors. A fix that holds becomes a known error. On the real app a new failure takes about 40 s to fix, 10 s of it diagnosis by the model. The same failure again skips search and the model: diagnosed in under 30 ms, fixed in about 30 s, almost all of it the check." },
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
