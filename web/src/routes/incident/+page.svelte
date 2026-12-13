<script lang="ts">
	import { goto } from "$app/navigation";
	import { onMount } from "svelte";

	// The incident view lives at /.
	onMount(() => void goto("/", { replace: true }));
</script>

<p class="font-body text-body-md text-on-surface-variant">Opening the incident view…</p>
