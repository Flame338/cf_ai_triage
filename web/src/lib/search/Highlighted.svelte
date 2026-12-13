<script lang="ts">
	import { splitSnippet } from "./text.ts";

	let { snippet }: { snippet: string } = $props();
	const parts = $derived(splitSnippet(snippet));
</script>

{#each parts as part, i (i)}{#if part.match}<mark class="bg-primary-container/40 text-on-surface rounded-sm px-0.5">{part.text}</mark>{:else}{part.text}{/if}{/each}
