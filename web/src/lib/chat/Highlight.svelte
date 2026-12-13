<script lang="ts">
	import { highlight } from "./grounding.ts";

	let { text }: { text: string } = $props();
	const parts = $derived(highlight(text));
</script>

{#each parts as part}{#if part.marked}<mark class="bg-primary-container text-on-primary-container rounded-sm px-0.5">{part.text}</mark>{:else}{part.text}{/if}{/each}
