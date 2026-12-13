<script lang="ts">
	import { live } from "#lib/live.svelte.ts";
	import type { RunView } from "#lib/types.ts";
	import { runLabel, shortId } from "./util.ts";

	let { selectedId, onselect }: { selectedId: string | null; onselect: (run: RunView) => void } = $props();

	const tone = (run: RunView) =>
		run.awaitingApproval
			? "bg-secondary-container text-on-secondary-container"
			: run.status === "complete"
				? "bg-tertiary-container text-on-tertiary-container"
				: run.status === "errored" || run.status === "terminated"
					? "bg-error-container text-on-error-container"
					: "bg-surface-container-high text-on-surface-variant";
</script>

<section aria-label="Recent workflow runs" class="p-gutter-lg rounded-md bg-surface-container border border-outline-variant flex flex-col gap-gutter-md">
	<div class="flex items-center justify-between">
		<h2 class="font-label text-label-lg text-on-surface">Workflow runs</h2>
		<span class="font-mono text-mono-sm text-on-surface-variant tabular-nums">{live.runs.length} {live.runs.length === 1 ? "run" : "runs"}</span>
	</div>
	{#if live.runs.length === 0}
		<p class="font-body text-body-md text-on-surface-variant">No runs yet.</p>
	{:else}
		<ul class="divide-y divide-outline-variant max-h-[280px] overflow-y-auto">
			{#each live.runs as run (run.id)}
				<li>
					<button
						type="button"
						title={run.id}
						aria-current={run.id === selectedId ? "true" : undefined}
						onclick={() => onselect(run)}
						class={[
							"w-full py-gutter-sm px-gutter-xs flex items-center justify-between gap-gutter-sm text-left rounded-sm transition-colors duration-state-change ease-out hover:bg-surface-container-low focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary",
							run.id === selectedId && "bg-surface-container-low",
						]}
					>
						<span class="flex flex-col min-w-0">
							<span class="font-mono text-mono-sm text-on-surface truncate">{shortId(run.id)}</span>
							<span class="font-label text-label-sm text-on-surface-variant">{run.path === "kedb" ? "KEDB fast path" : run.path === "llama" ? "LuxCore + Llama" : "no path yet"}</span>
						</span>
						<span class="px-gutter-sm py-gutter-xs rounded-sm font-label text-label-sm shrink-0 {tone(run)}">{runLabel(run)}</span>
					</button>
				</li>
			{/each}
		</ul>
	{/if}
</section>
