<script lang="ts">
	import Icon from "#lib/components/Icon.svelte";
	import { live } from "#lib/live.svelte.ts";
	import { Select, SelectContent, SelectItem, SelectLabel, SelectTrigger } from "@ui-sdk/svelte/select";
	import type { RunView } from "#lib/types.ts";
	import Diagnosis from "./Diagnosis.svelte";
	import PhaseStepper from "./PhaseStepper.svelte";
	import RunWaterfall from "./RunWaterfall.svelte";
	import { outcomeText } from "./outcome.ts";
	import { diagnoseMs, HUMAN_GATES, clock, percent, runLabel, seconds, shortId } from "./util.ts";

	let { run, now, onselect }: { run: RunView | null; now: number; onselect: (id: string) => void } = $props();

	const kedb = $derived(run?.proposal?.source === "kedb" ? run.proposal : null);
	const chip = "px-gutter-sm py-gutter-xs rounded-sm font-label text-label-sm";
	const tone = (r: RunView) =>
		r.awaitingApproval
			? "bg-secondary-container text-on-secondary-container"
			: r.status === "complete"
				? "bg-tertiary-container text-on-tertiary-container"
				: r.status === "errored" || r.status === "terminated"
					? "bg-error-container text-on-error-container"
					: "bg-surface-container-high text-on-surface";

	let failedOnly = $state(false);

	const outcome = $derived(run ? outcomeText(run.output, run.error, run.proposal?.source === "kedb") : null);
	const fallback = $derived(run?.fallback ?? null);
	const sentence = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
	const memory = $derived.by(() => {
		const ms = run ? diagnoseMs(run) : null;
		if (!run || ms === null || !run.path || run.fallback) return null;
		if (run.path === "llama") return { lead: "New incident. ", text: `LuxCore found the runbooks and Llama diagnosed it in ${seconds(ms)}. If the fix verifies, Triage remembers it and a repeat skips both.`, kind: "llama" as const };
		const slow = live.runs.find((r) => r.path === "llama" && diagnoseMs(r) !== null);
		const slowMs = slow ? diagnoseMs(slow) : null;
		const keId = run.proposal?.source === "kedb" ? run.proposal.knownErrorId : null;
		return {
			lead: "Seen this before. ",
			text: `${keId?.startsWith("ke-") ? `A known error learned in run ${shortId(keId.slice(3))}` : "A known error"} matched, so the run skipped LuxCore search and the Llama call. Diagnosed in ${seconds(ms)}${slowMs !== null ? `; the last new incident took ${seconds(slowMs)}.` : "."}`,
			kind: "kedb" as const,
		};
	});

	const log = $derived.by(() => {
		if (!run || run.guardChecks.length === 0) return null;
		const held = new Set(run.guardChecks.filter((c) => !c.passed && HUMAN_GATES.has(c.name)).map((c) => c.name));
		const failed = run.guardChecks.filter((c) => !c.passed && !HUMAN_GATES.has(c.name)).length;
		const parts = [`${run.guardChecks.length} checks`];
		if (held.size > 0) parts.push(`held for a human by ${[...held].join(", ")}`);
		if (failed > 0) parts.push(`${failed} failed`);
		return { summary: `Decision log · ${parts.join(" · ")}`, rows: failedOnly ? run.guardChecks.filter((c) => !c.passed) : run.guardChecks };
	});
</script>

<section aria-label="Workflow run" class="p-gutter-md rounded-md bg-surface-container border border-outline-variant flex flex-col gap-gutter-md">
	<div class="flex flex-wrap items-center justify-between gap-gutter-sm">
		<div class="flex flex-wrap items-center gap-gutter-sm min-w-0">
			<h2 class="font-title text-title-sm text-on-surface">Workflow run</h2>
			{#if run && live.runs.length > 1}
				<Select value={run.id} onValueChange={(id) => id && onselect(id)}>
					<SelectLabel class="sr-only">Choose a run</SelectLabel>
					<SelectTrigger class="inline-flex items-center gap-gutter-xs px-gutter-sm py-gutter-xs rounded border border-outline-variant bg-surface-container-low font-mono text-mono-sm text-on-surface hover:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
						<span>{shortId(run.id)}</span>
						<Icon name="unfold_more" class="text-on-surface-variant" size={16} />
					</SelectTrigger>
					<SelectContent class="m-0 min-w-(--anchor-width) max-h-(--available-height) overflow-y-auto p-gutter-xs rounded-md bg-surface-container border border-outline-variant shadow-lg flex flex-col">
						{#each live.runs as r (r.id)}
							<SelectItem value={r.id} class="flex items-center justify-between gap-gutter-md px-gutter-sm py-gutter-xs rounded-sm font-mono text-mono-sm text-on-surface cursor-default data-highlighted:bg-surface-container-high data-selected:font-medium">
								<span>{shortId(r.id)}</span>
								<span class="{chip} {tone(r)}">{runLabel(r)}</span>
							</SelectItem>
						{/each}
					</SelectContent>
				</Select>
			{:else if run}
				<span class="font-mono text-mono-sm text-on-surface-variant truncate" title={run.id}>{shortId(run.id)}</span>
			{/if}
		</div>
		<div class="flex flex-wrap items-center gap-gutter-xs">
			{#if run?.path}
				<span class="{chip} bg-surface-container-high text-on-surface">{run.fallback ? "KEDB fast path → LuxCore + Llama slow path" : run.path === "kedb" ? "KEDB fast path" : "LuxCore + Llama slow path"}</span>
			{/if}
			{#if kedb}
				<span class="{chip} bg-tertiary-container text-on-tertiary-container tabular-nums" title="Jaccard {kedb.overlap.jaccard.toFixed(2)}, containment {kedb.overlap.containment.toFixed(2)}">{percent(kedb.overlap.jaccard)} match · {shortId(kedb.knownErrorId)}</span>
			{/if}
			{#if run?.metrics.totalMs !== null && run?.metrics.totalMs !== undefined}
				<span class="{chip} bg-surface-container-high text-on-surface-variant tabular-nums" title="End-to-end run duration">{seconds(run.metrics.totalMs)}</span>
			{/if}
			{#if run && (run.metrics.neurons > 0 || (run.status === "complete" && run.path !== null))}
				<span class="{chip} bg-surface-container-high text-on-surface-variant tabular-nums" title="Estimated Workers AI neurons">{run.metrics.neurons} neurons</span>
			{/if}
			{#if run}
				<span class="{chip} {tone(run)}">{runLabel(run)}</span>
			{:else if live.health?.status === "DEGRADED"}
				<span class="{chip} bg-secondary-container text-on-secondary-container">Ready to remediate</span>
			{/if}
		</div>
	</div>

	<PhaseStepper {run} {now} />

	{#if fallback}
		<section aria-label="Fast-path fallback" class="p-gutter-md rounded border bg-error-container border-error flex flex-col gap-gutter-xs font-body text-body-md text-on-error-container text-pretty">
			<p><strong class="font-semibold">Fast path failed.</strong>{" "}{sentence(fallback.demoted)}</p>
			{#if fallback.compensation}
				<p><strong class="font-semibold">{fallback.compensation.passed ? "Rolled back." : "Not rolled back."}</strong>{" "}{sentence(fallback.compensation.detail)}</p>
			{/if}
			<p><strong class="font-semibold">{fallback.state === "retrying" ? "Fell back to the LuxCore + Llama slow path." : "Escalated to a human."}</strong>{" "}{sentence(fallback.detail)}</p>
		</section>
	{/if}

	{#if memory}
		<p class="p-gutter-md rounded border font-body text-body-md text-on-surface text-pretty {memory.kind === 'kedb' ? 'bg-tertiary-container border-tertiary' : 'bg-surface-container-low border-outline-variant'}">
			<strong class="font-semibold">{memory.lead}</strong>{memory.text}
		</p>
	{/if}

	{#if run}<RunWaterfall {run} {now} />{/if}

	{#if outcome}<p class="font-body text-body-md text-on-surface-variant text-pretty">{outcome}</p>{/if}

	{#if run?.proposal && !run.awaitingApproval}<Diagnosis proposal={run.proposal} />{/if}

	{#if log}
		<details class="group rounded border border-outline-variant bg-surface-container-low">
			<summary class="cursor-pointer list-none px-gutter-md py-gutter-sm font-label text-label-sm text-on-surface flex items-center justify-between gap-gutter-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded">
				<span class="text-pretty">{log.summary}</span>
				<Icon name="expand_more" class="shrink-0 transition-transform duration-state-change group-open:rotate-180" size={18} />
			</summary>
			<div class="px-gutter-md pb-gutter-md flex flex-col gap-gutter-sm">
				<label class="flex items-center gap-gutter-xs font-label text-label-sm text-on-surface-variant cursor-pointer">
					<input type="checkbox" bind:checked={failedOnly} class="accent-primary" /> Failed checks only
				</label>
				<div class="overflow-x-auto">
					<table class="w-full text-left font-mono text-mono-sm">
						<thead class="text-on-surface-variant">
							<tr><th class="py-gutter-xs pr-gutter-md font-medium">Phase</th><th class="py-gutter-xs pr-gutter-md font-medium">Check</th><th class="py-gutter-xs pr-gutter-md font-medium">Result</th><th class="py-gutter-xs pr-gutter-md font-medium">Detail</th><th class="py-gutter-xs font-medium">Time</th></tr>
						</thead>
						<tbody class="divide-y divide-outline-variant align-top">
							{#each log.rows as c, i (i)}
								<tr>
									<td class="py-gutter-xs pr-gutter-md text-on-surface-variant">{c.phase}</td>
									<td class="py-gutter-xs pr-gutter-md text-on-surface wrap-anywhere">{c.name}</td>
									<td class="py-gutter-xs pr-gutter-md font-medium {c.passed ? 'text-tertiary' : 'text-error'}">{c.passed ? "pass" : "fail"}</td>
									<td class="py-gutter-xs pr-gutter-md text-on-surface min-w-48 wrap-anywhere">{c.detail}</td>
									<td class="py-gutter-xs text-on-surface-variant tabular-nums">{clock(c.createdAtMs)}</td>
								</tr>
							{:else}
								<tr><td colspan="5" class="py-gutter-sm text-on-surface-variant">No failed checks.</td></tr>
							{/each}
						</tbody>
					</table>
				</div>
			</div>
		</details>
	{/if}
</section>
