<script lang="ts">
	import { live } from "#lib/live.svelte.ts";
	import { SHORTCUT_TYPES } from "#lib/types.ts";

	const canInject = $derived(!live.busy && live.health?.status === "HEALTHY");
</script>

<footer class="border-t border-outline-variant bg-surface-container-low">
	<div class="max-w-[1440px] mx-auto px-gutter-lg md:px-page-margin py-gutter-md flex flex-wrap items-center justify-between gap-gutter-md">
		<div class="flex flex-wrap items-center gap-gutter-sm">
			<span class="font-label text-label-sm text-on-surface-variant mr-gutter-xs" title="Faults, runs, chat and the KEDB here are yours alone; this sandbox is deleted after a day unused">YOUR SANDBOX · BREAK SOMETHING</span>
			{#each SHORTCUT_TYPES as failureType, i (failureType)}
				<button
					type="button"
					disabled={!canInject}
					title={canInject ? `Inject ${failureType} (key ${i + 1})` : "Reset the demo before injecting another failure"}
					onclick={() => live.inject(failureType)}
					class="inline-flex items-center gap-gutter-xs px-gutter-sm py-gutter-xs rounded-sm bg-surface-container-high border border-outline-variant font-mono text-mono-sm text-on-surface hover:border-primary active:translate-y-px transition-colors duration-state-change ease-out disabled:opacity-50 disabled:hover:border-outline-variant disabled:active:translate-y-0"
				>
					[{i + 1}] {failureType === "bad_config_deploy" ? "real app" : failureType}
				</button>
			{/each}
		</div>
		<button
			type="button"
			disabled={live.busy}
			title="Clears your sandbox's incident logs and chat and returns it to HEALTHY; keeps its KEDB and learned postmortems. Other visitors are not affected (key R)"
			onclick={() => live.reset()}
			class="font-mono text-mono-sm text-on-surface-variant hover:text-on-surface transition-colors duration-state-change ease-out disabled:opacity-50"
		>
			[R] Reset Sandbox
		</button>
	</div>
</footer>
