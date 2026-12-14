<script lang="ts">
	import type { ClassValue } from "svelte/elements";
	import type { IconName } from "#lib/icons.ts";

	let { name, class: className }: { name: IconName; class?: ClassValue } = $props();
</script>

<span class={["material-symbols-outlined", className]} aria-hidden="true">{name}</span>
