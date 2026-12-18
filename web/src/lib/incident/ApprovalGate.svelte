<script lang="ts">
	import Icon from "#lib/components/Icon.svelte";
	import { ACTIONS } from "../../../../src/core/actions.ts";
	import { proposedActionOf } from "../../../../src/core/console.ts";
	import { live } from "#lib/live.svelte.ts";
	import type { RunView } from "#lib/types.ts";
	import ActionDiffPreview from "./ActionDiffPreview.svelte";
	import { APPROVAL_GATE_ID, percent, score, shortId } from "./util.ts";

	let { run }: { run: RunView } = $props();

	let approver = $state(typeof localStorage === "undefined" ? "" : (localStorage.getItem("approver") ?? ""));
	let error = $state<string | null>(null);
	let input = $state<HTMLInputElement>();

	const proposal = $derived(run.proposal);
	const actionId = $derived(proposal ? proposedActionOf(proposal) : null);
	const action = $derived(actionId ? ACTIONS[actionId] : null);
	const proposed = $derived(run.decision.find((c) => c.name === "outcome_proposed"));
	const reasons = $derived(run.decision.filter((c) => !c.passed));

	const label = "font-label text-label-sm text-on-surface-variant";
	const body = "font-body text-body-md text-on-surface text-pretty";
	const badge = "px-gutter-sm py-gutter-xs rounded-sm font-label text-label-sm shrink-0";

	function decide(approved: boolean) {
		const by = approver.trim();
		if (!by) {
			error = "Enter your name to sign the decision.";
			input?.focus();
			return;
		}
		error = null;
		localStorage.setItem("approver", by);
		void live.answer(run.id, approved, by);
	}
</script>

<section id={APPROVAL_GATE_ID} tabindex="-1" aria-label="Approval gate" role="alert" class="focus:outline-none rounded-md bg-surface-container border border-primary overflow-hidden grid grid-cols-1 md:grid-cols-12 divide-y md:divide-y-0 md:divide-x divide-outline-variant animate-smooth-reveal">
	<div class="md:col-span-7 p-gutter-md flex flex-col justify-between gap-gutter-sm">
		<div class="flex flex-col gap-gutter-sm">
			<div class="flex flex-wrap items-center justify-between gap-gutter-sm">
				<div class="flex items-center gap-gutter-sm">
					<span class="px-gutter-sm py-gutter-xs rounded-sm bg-secondary-container text-on-secondary-container font-mono text-mono-sm">3 · APPROVE</span>
					<h2 class="font-title text-title-sm text-on-surface">{proposal?.source === "kedb" ? "Known error & proposed fix" : "Diagnosis & proposed fix"}</h2>
				</div>
				{#if proposal?.source === "llama" && proposal.outcome.status === "proposed"}
					<span class="font-mono text-mono-sm text-on-surface-variant tabular-nums">{percent(proposal.outcome.confidence)} confidence</span>
				{:else if proposal?.source === "kedb"}
					<span class="font-mono text-mono-sm text-on-surface-variant tabular-nums">jaccard {score(proposal.overlap.jaccard)}</span>
				{/if}
			</div>

			<dl class="grid grid-cols-1 gap-gutter-xs">
				{#if proposal?.source === "kedb"}
					<div class="flex flex-col">
						<dt class={label}>Matched known error</dt>
						<dd class="font-mono text-mono-sm text-on-surface" title={proposal.knownErrorId}>{shortId(proposal.knownErrorId)} · containment {score(proposal.overlap.containment)}</dd>
					</div>
				{:else if proposal?.outcome.status === "proposed"}
					<div class="flex flex-col">
						<dt class={label}>Summary</dt>
						<dd class={body}>{proposal.outcome.summary}</dd>
					</div>
					<div class="flex flex-col">
						<dt class={label}>Root cause</dt>
						<dd class={body}>{proposal.outcome.rootCause}</dd>
					</div>
				{:else}
					<div class="flex flex-col">
						<dt class={label}>Proposal</dt>
						<dd class={body}>{proposed?.detail ?? "No action proposed."}</dd>
					</div>
				{/if}
				{#if reasons.length > 0}
					<div class="flex flex-col">
						<dt class={label}>Held by</dt>
						<dd>
							<ul class="flex flex-col gap-gutter-xs {body}">
								{#each reasons as c, i (i)}<li><code class="font-mono text-mono-sm">{c.name}</code> {c.detail}</li>{/each}
							</ul>
						</dd>
					</div>
				{/if}
			</dl>
		</div>

		{#if run.actionDiff}
			<ActionDiffPreview diff={run.actionDiff} />
		{/if}

		{#if actionId && action}
			<div class="px-gutter-md py-gutter-sm rounded bg-surface-container-low border border-outline-variant flex flex-wrap items-center justify-between gap-gutter-sm">
				<div class="flex items-center gap-gutter-sm min-w-0">
					<span class={label}>Playbook:</span>
					<code class="font-mono text-mono-sm text-on-surface break-all">{actionId}</code>
				</div>
				<span class="font-mono text-mono-sm text-on-surface-variant">{action.scope} scope</span>
			</div>
		{/if}
	</div>

	<form
		class="md:col-span-5 p-gutter-md bg-surface-container-low flex flex-col justify-between gap-gutter-sm"
		onsubmit={(e) => {
			e.preventDefault();
			decide(true);
		}}
	>
		<div class="flex flex-col gap-gutter-xs">
			<div class="flex items-center justify-between gap-gutter-xs">
				<span class="font-label text-label-lg text-on-surface">Operator sign-off</span>
				{#if action}
					<span class="{badge} {action.reversible ? 'bg-tertiary-container text-on-tertiary-container' : 'bg-secondary-container text-on-secondary-container'}">{action.reversible ? "Reversible" : "Non-reversible"}</span>
				{/if}
			</div>
			<p class="font-body text-body-md text-on-surface-variant text-pretty">
				{#if action}{action.label}. {action.reversible ? "Can be undone afterwards." : "Cannot be undone once executed."}{:else}Approving lets the run continue to apply.{/if}
			</p>
		</div>

		<div class="flex flex-col gap-gutter-sm">
			<input
				bind:this={input}
				bind:value={approver}
				oninput={() => approver.trim() && (error = null)}
				type="text"
				aria-label="Approver name"
				placeholder="Your name"
				aria-invalid={error ? "true" : undefined}
				aria-describedby="approver-error"
				class="w-full px-gutter-md py-gutter-sm rounded bg-surface-container border border-outline-variant font-body text-body-md text-on-surface placeholder:text-on-surface-variant focus-visible:outline-none focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-primary aria-invalid:border-error"
			/>
			<p id="approver-error" class="font-body text-body-md text-error" hidden={!error}>{error}</p>
			<div class="grid grid-cols-2 gap-gutter-sm">
				<button type="submit" disabled={live.busy} class="inline-flex items-center justify-center gap-gutter-xs px-gutter-md py-gutter-sm rounded bg-primary text-on-primary hover:bg-primary-container active:translate-y-px transition-colors duration-state-change ease-out font-label text-label-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50">
					<Icon name="check_circle" size={16} />
					<span>Approve</span>
				</button>
				<button type="button" disabled={live.busy} onclick={() => decide(false)} class="inline-flex items-center justify-center gap-gutter-xs px-gutter-md py-gutter-sm rounded bg-surface-container border border-outline-variant text-error hover:border-error hover:bg-error-container hover:text-on-error-container active:translate-y-px transition-colors duration-state-change ease-out font-label text-label-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-error disabled:opacity-50">
					<Icon name="cancel" size={16} />
					<span>Reject</span>
				</button>
			</div>
		</div>
	</form>
</section>
