<script lang="ts">
	import { live } from "#lib/live.svelte.ts";
	import type { RunView } from "#lib/types.ts";
	import Diagnosis from "./Diagnosis.svelte";
	import { shortId } from "./util.ts";

	let { run }: { run: RunView } = $props();

	let approver = $state(typeof localStorage === "undefined" ? "" : (localStorage.getItem("approver") ?? ""));
	let error = $state<string | null>(null);
	let input = $state<HTMLInputElement>();

	const proposed = $derived(run.guardChecks.find((c) => c.phase === "decide" && c.name === "outcome_proposed"));
	const reasons = $derived(run.guardChecks.filter((c) => c.phase === "decide" && !c.passed));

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

<section aria-label="Approval needed" role="alert" class="p-gutter-lg rounded-md bg-secondary-container border border-outline-variant flex flex-col gap-gutter-md animate-smooth-reveal">
	<div class="flex items-center gap-gutter-sm">
		<span class="material-symbols-outlined text-on-secondary-container" aria-hidden="true">gavel</span>
		<h2 class="font-title text-title-sm text-on-secondary-container">Approval needed</h2>
	</div>
	<p class="font-body text-body-md text-on-surface text-pretty">Run {shortId(run.id)}: {proposed?.detail ?? "a proposed action"}.</p>
	{#if run.proposal}<Diagnosis proposal={run.proposal} compact />{/if}
	{#if reasons.length > 0}
		<div class="flex flex-col gap-gutter-xs">
			<span class="font-label text-label-sm text-on-secondary-container">Held by</span>
			<ul class="flex flex-col gap-gutter-xs font-body text-body-md text-on-surface">
				{#each reasons as c, i (i)}<li><code class="font-mono text-mono-sm">{c.name}</code> {c.detail}</li>{/each}
			</ul>
		</div>
	{/if}
	<form
		class="flex flex-col gap-gutter-sm"
		onsubmit={(e) => {
			e.preventDefault();
			decide(true);
		}}
	>
		<div class="flex flex-wrap items-center gap-gutter-sm">
			<input
				bind:this={input}
				bind:value={approver}
				oninput={() => approver.trim() && (error = null)}
				type="text"
				aria-label="Approver"
				placeholder="Your name"
				aria-invalid={error ? "true" : undefined}
				aria-describedby="approver-error"
				class="flex-1 min-w-40 px-gutter-md py-gutter-sm rounded bg-surface-container border border-outline-variant font-body text-body-md text-on-surface placeholder:text-on-surface-variant focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary aria-invalid:border-error"
			/>
			<button type="submit" disabled={live.busy} class="px-gutter-lg py-gutter-sm rounded bg-primary text-on-primary font-label text-label-lg hover:bg-primary-container active:translate-y-px transition-colors duration-state-change ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50">Approve</button>
			<button type="button" disabled={live.busy} onclick={() => decide(false)} class="px-gutter-lg py-gutter-sm rounded bg-error-container text-on-error-container border border-error font-label text-label-lg active:translate-y-px transition-colors duration-state-change ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-error disabled:opacity-50">Reject</button>
		</div>
		<p id="approver-error" class="font-body text-body-md text-error" hidden={!error}>{error}</p>
	</form>
</section>
