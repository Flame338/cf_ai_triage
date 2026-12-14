<script lang="ts">
	import type { ClassValue } from "svelte/elements";
	import type { IconName } from "#lib/icons.ts";

	let { name, size = 24, class: className }: { name: IconName; size?: 15 | 16 | 18 | 24; class?: ClassValue } = $props();
</script>

<span class={["material-symbols-outlined", className]} style:font-size="{size}px" aria-hidden="true">{name}</span>
