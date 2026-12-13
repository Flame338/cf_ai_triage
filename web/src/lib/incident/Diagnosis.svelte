<script lang="ts">
	import type { ProposalView } from "#lib/types.ts";
	import { percent, score, shortId } from "./util.ts";

	let { proposal, compact = false }: { proposal: ProposalView; compact?: boolean } = $props();

	const label = "font-label text-label-sm text-on-surface-variant";
	const chip = "px-gutter-xs py-0.5 rounded-sm bg-surface-container-high border border-outline-variant font-mono text-mono-sm text-on-surface break-all";
</script>

<div class="p-gutter-md rounded bg-surface-container-low border border-outline-variant flex flex-col gap-gutter-sm">
	<h4 class="font-label text-label-lg text-on-surface">{proposal.source === "kedb" ? "Known error" : "Diagnosis"}</h4>
	<dl class="grid grid-cols-[auto_1fr] gap-x-gutter-md gap-y-gutter-xs font-body text-body-md text-on-surface">
		{#if proposal.source === "kedb"}
			<dt class={label}>Matched known error</dt>
			<dd>
				<code class={chip} title={proposal.knownErrorId}>{shortId(proposal.knownErrorId)}</code>
				<span class="font-mono text-mono-sm text-on-surface-variant tabular-nums"> jaccard {score(proposal.overlap.jaccard)} · containment {score(proposal.overlap.containment)}</span>
			</dd>
			<dt class={label}>Proposes</dt>
			<dd><code class={chip}>{proposal.actionId}</code></dd>
		{:else if proposal.outcome.status === "proposed"}
			{@const o = proposal.outcome}
			<dt class={label}>Summary</dt>
			<dd class="text-pretty">{o.summary}</dd>
			<dt class={label}>Root cause</dt>
			<dd class="text-pretty">{o.rootCause}</dd>
			{#if !compact}
				<dt class={label}>Rationale</dt>
				<dd class="text-pretty">{shortId(o.rationale)}</dd>
			{/if}
			<dt class={label}>Confidence</dt>
			<dd class="tabular-nums">{percent(o.confidence)}</dd>
			<dt class={label}>Proposes</dt>
			<dd><code class={chip}>{o.actionId}</code></dd>
			{#if !compact}
				<dt class={label}>Evidence</dt>
				<dd class="flex flex-wrap gap-gutter-xs">
					{#each proposal.evidence as id (id)}<code class={chip} title={id}>{shortId(id)}</code>{:else}none retrieved{/each}
				</dd>
			{/if}
		{:else}
			{@const o = proposal.outcome}
			<dt class={label}>No diagnosis</dt>
			<dd class="text-pretty">{o.attempts === 0 ? o.reason : `${o.reason} (after ${o.attempts} ${o.attempts === 1 ? "attempt" : "attempts"})`}</dd>
			{#if o.errors.length > 0}
				<dt class={label}>Errors</dt>
				<dd>
					<ul class="list-disc pl-gutter-lg">
						{#each o.errors as error, i (i)}<li class="text-pretty">{error}</li>{/each}
					</ul>
				</dd>
			{/if}
			{#if !compact}
				<dt class={label}>Evidence</dt>
				<dd class="flex flex-wrap gap-gutter-xs">
					{#each proposal.evidence as id (id)}<code class={chip} title={id}>{shortId(id)}</code>{:else}none retrieved{/each}
				</dd>
			{/if}
		{/if}
	</dl>
</div>
