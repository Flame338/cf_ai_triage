<script lang="ts">
	import { live } from "#lib/live.svelte.ts";
	import type { RunView, StageState } from "#lib/types.ts";
	import Diagnosis from "./Diagnosis.svelte";
	import { outcomeText } from "./outcome.ts";
	import { diagnoseMs, HUMAN_GATES, clock, runLabel, seconds, shortId, STAGE_LABELS } from "./util.ts";

	let { run, now }: { run: RunView | null; now: number } = $props();

	let failedOnly = $state(false);

	const STATE_ICON: Record<StageState, string> = { done: "check_circle", failed: "cancel", active: "progress_activity", pending: "radio_button_unchecked", skipped: "remove" };
	const CARD: Record<StageState, string> = {
		done: "bg-surface-container-low border-outline-variant",
		failed: "bg-error-container border-error",
		active: "bg-surface-container-low border-primary",
		pending: "bg-surface-container border-outline-variant border-dashed opacity-70",
		skipped: "bg-surface-container border-outline-variant border-dashed opacity-50",
	};
	const HEAD: Record<StageState, string> = {
		done: "text-tertiary",
		failed: "text-on-error-container",
		active: "text-on-surface",
		pending: "text-on-surface-variant",
		skipped: "text-on-surface-variant line-through",
	};

	function note(r: RunView, stage: RunView["stages"][number]): string {
		if (stage.stage === "stabilize" && r.stabilizeEndsAtMs !== null) return `${Math.max(0, Math.ceil((r.stabilizeEndsAtMs - now) / 1000))}s left`;
		if (stage.stage === "approval" && r.awaitingApproval) return "waiting for you";
		if (stage.stage === "diagnose" && stage.state === "skipped" && r.path === "kedb") return "skipped: fast path";
		return stage.state;
	}

	const outcome = $derived(run ? outcomeText(run.output, run.error, run.proposal?.source === "kedb") : null);
	const memory = $derived.by(() => {
		const ms = run ? diagnoseMs(run) : null;
		if (!run || ms === null || !run.path) return null;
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

<section aria-label="Workflow run progress" class="p-gutter-md rounded-md bg-surface-container border border-outline-variant flex flex-col gap-gutter-sm">
	<div class="flex flex-wrap items-center justify-between gap-gutter-sm">
		<div class="flex flex-wrap items-center gap-gutter-sm min-w-0">
			<span class="font-title text-title-sm text-on-surface">Workflow run</span>
			<span class="font-mono text-mono-sm text-on-surface-variant truncate" title={run?.id ?? ""}>{run ? shortId(run.id) : "none selected"}</span>
		</div>
		<div class="flex flex-wrap items-center gap-gutter-xs">
			{#if run?.path}
				<span class="px-gutter-sm py-gutter-xs rounded-sm bg-surface-container-high text-on-surface font-label text-label-sm">{run.path === "kedb" ? "KEDB fast path" : "LuxCore + Llama slow path"}</span>
			{/if}
			{#if run}
				<span class="px-gutter-sm py-gutter-xs rounded-sm font-label text-label-sm {run.awaitingApproval ? 'bg-secondary-container text-on-secondary-container' : run.status === 'complete' ? 'bg-tertiary-container text-on-tertiary-container' : run.status === 'errored' ? 'bg-error-container text-on-error-container' : 'bg-surface-container-high text-on-surface'}">{runLabel(run)}</span>
			{:else if live.health?.status === "DEGRADED"}
				<span class="px-gutter-sm py-gutter-xs rounded-sm bg-secondary-container text-on-secondary-container font-label text-label-sm">Ready to remediate</span>
			{/if}
		</div>
	</div>

	{#if memory}
		<p class="p-gutter-md rounded border font-body text-body-md text-on-surface text-pretty {memory.kind === 'kedb' ? 'bg-tertiary-container border-tertiary' : 'bg-surface-container-low border-outline-variant'}">
			<strong class="font-semibold">{memory.lead}</strong>{memory.text}
		</p>
	{/if}

	{#if run && run.stages.length > 0}
		<ol class="grid grid-cols-2 md:grid-cols-4 gap-gutter-sm">
			{#each run.stages as stage, i (stage.stage)}
				{@const waiting = stage.stage === "approval" && run.awaitingApproval}
				{@const extra = note(run, stage)}
				<li aria-label="{STAGE_LABELS[stage.stage]}: {extra}" title={extra} aria-current={stage.state === "active" ? "step" : undefined} class="px-gutter-sm py-gutter-sm rounded border flex flex-wrap items-center justify-between gap-x-gutter-xs transition-colors duration-state-change ease-out {waiting ? 'bg-surface-container border-primary' : CARD[stage.state]}">
					<span class="font-mono text-mono-sm min-w-0 {waiting ? 'text-on-surface' : HEAD[stage.state]}">{String(i + 1).padStart(2, "0")} · {STAGE_LABELS[stage.stage]}</span>
					<span class="flex items-center gap-gutter-xs shrink-0 ml-auto">
						{#if extra !== stage.state && !waiting}<span class="font-label text-label-sm tabular-nums text-on-surface-variant">{extra}</span>{/if}
						<span class="material-symbols-outlined text-[16px] {waiting ? 'text-secondary' : HEAD[stage.state]} {stage.state === 'active' && !waiting ? 'animate-spin' : ''}" aria-hidden="true">{waiting ? "pending" : STATE_ICON[stage.state]}</span>
					</span>
				</li>
			{/each}
		</ol>
	{:else}
		<p class="font-body text-body-md text-on-surface-variant">{run ? "Waiting for the first stage." : live.health?.status === "DEGRADED" ? "Something is broken. Press Remediate to start a run." : "No runs yet. Break something in step 1, then press Remediate."}</p>
	{/if}

	{#if outcome}<p class="font-body text-body-md text-on-surface-variant text-pretty">{outcome}</p>{/if}

	{#if run?.proposal && !run.awaitingApproval}<Diagnosis proposal={run.proposal} />{/if}

	{#if log}
		<details class="group rounded border border-outline-variant bg-surface-container-low">
			<summary class="cursor-pointer list-none px-gutter-md py-gutter-sm font-label text-label-sm text-on-surface flex items-center justify-between gap-gutter-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded">
				<span class="text-pretty">{log.summary}</span>
				<span class="material-symbols-outlined text-[18px] shrink-0 transition-transform duration-state-change group-open:rotate-180" aria-hidden="true">expand_more</span>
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
									<td class="py-gutter-xs pr-gutter-md text-on-surface">{c.name}</td>
									<td class="py-gutter-xs pr-gutter-md font-medium {c.passed ? 'text-tertiary' : 'text-error'}">{c.passed ? "pass" : "fail"}</td>
									<td class="py-gutter-xs pr-gutter-md text-on-surface min-w-48">{c.detail}</td>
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
