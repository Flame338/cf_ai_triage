<script lang="ts">
	import { live } from "#lib/live.svelte.ts";

	const tone = $derived(
		live.health?.status === "HEALTHY"
			? "bg-tertiary-container text-on-tertiary-container"
			: live.health?.status === "HEALING"
				? "bg-secondary-container text-on-secondary-container"
				: live.health?.status === "DEGRADED"
					? "bg-error-container text-on-error-container"
					: "bg-surface-container-high text-on-surface-variant",
	);
</script>

<span role="status" aria-live="polite" class={["inline-flex items-center px-gutter-sm py-gutter-xs rounded-sm font-mono text-mono-sm transition-colors duration-state-change ease-out", tone]}>
	{live.health?.status ?? "…"}
</span>
