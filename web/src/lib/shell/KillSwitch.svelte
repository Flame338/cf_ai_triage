<script lang="ts">
	import { live } from "#lib/live.svelte.ts";

	const set = (enabled: boolean) => {
		if (enabled !== live.killSwitch) void live.setKillSwitch(enabled);
	};
</script>

<div
	role="radiogroup"
	aria-label="Kill switch"
	title="When on, every remediation waits for a human to approve it"
	class="inline-flex items-center gap-gutter-xs p-gutter-xs rounded bg-surface-container border border-outline-variant shrink-0"
>
	<span class="font-label text-label-sm text-on-surface-variant px-gutter-xs">Kill switch:</span>
	{#each [false, true] as enabled (enabled)}
		{@const selected = live.killSwitch === enabled}
		<button
			type="button"
			role="radio"
			aria-checked={selected}
			disabled={live.busy}
			onclick={() => set(enabled)}
			class={[
				"px-gutter-sm py-gutter-xs rounded-sm font-mono text-mono-sm transition-colors duration-state-change ease-out shrink-0 disabled:cursor-wait",
				selected ? (enabled ? "bg-secondary text-on-secondary" : "bg-primary text-on-primary") : "text-on-surface-variant hover:text-on-surface",
			]}
		>
			{enabled ? "ON" : "OFF"}
		</button>
	{/each}
</div>
