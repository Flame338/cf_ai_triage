<script module lang="ts">
	export type CardState = "open" | "sending" | "sent" | "failed" | "stale";
	export interface Card {
		entryId: number;
		runId: string;
		approved: boolean;
		state: CardState;
		note: string;
	}
</script>

<script lang="ts">
	import type { RunView } from "#lib/types.ts";

	let {
		card,
		run,
		approver = $bindable(),
		nameError,
		onconfirm,
		oncancel,
	}: {
		card: Card;
		run: RunView | null;
		approver: string;
		nameError: boolean;
		onconfirm: () => void;
		oncancel: () => void;
	} = $props();

	const verb = $derived(card.approved ? "Approve" : "Reject");
	const proposed = $derived(run?.guardChecks.find((check) => check.phase === "decide" && check.name === "outcome_proposed"));
	const holds = $derived(run?.guardChecks.filter((check) => check.phase === "decide" && !check.passed) ?? []);
	const actionable = $derived(card.state === "open");
	const status = $derived(
		{
			open: "",
			sending: "Sending…",
			sent: `${card.approved ? "Approved" : "Rejected"} by ${approver}. The run re-checks live health before it applies anything.`,
			stale: card.note || `Run ${card.runId} is no longer waiting for approval (${run?.status ?? "unknown"}).`,
			failed: `${card.note} Send the command again to retry.`,
		}[card.state],
	);
	let nameInput = $state<HTMLInputElement>();
	$effect(() => {
		if (nameError) nameInput?.focus();
	});
</script>

<div role="alertdialog" aria-label="{verb} run {card.runId}" class="p-gutter-lg rounded-md bg-surface-container-low border border-primary flex flex-col gap-gutter-md animate-snappy-in">
	<h3 class="font-title text-title-sm text-on-surface">{verb} run?</h3>
	<p class="font-body text-body-md text-on-surface wrap-anywhere">
		Run <span class="font-mono text-mono-sm">{card.runId}</span>: {proposed?.detail ?? "a proposed action"}.
	</p>
	{#if holds.length}
		<div class="flex flex-col gap-gutter-xs">
			<span class="font-label text-label-sm text-on-surface-variant">Held by</span>
			<ul class="flex flex-col gap-gutter-xs">
				{#each holds as check (check.name)}
					<li class="font-body text-body-md text-on-surface"><code class="font-mono text-mono-sm">{check.name}</code> {check.detail}</li>
				{/each}
			</ul>
		</div>
	{/if}
	<div class="flex flex-wrap items-center gap-gutter-sm">
		<label class="flex items-center gap-gutter-sm font-label text-label-sm text-on-surface-variant">
			{verb} as
			<input
				bind:this={nameInput}
				bind:value={approver}
				type="text"
				placeholder="Your name"
				disabled={!actionable}
				aria-invalid={nameError}
				aria-describedby={nameError ? "approver-error" : undefined}
				class="px-gutter-md py-gutter-xs rounded bg-surface-container text-on-surface placeholder:text-outline border border-outline-variant font-body text-body-md focus:outline-none focus:border-primary focus-visible:ring-2 focus-visible:ring-primary aria-invalid:border-error disabled:opacity-60"
			/>
		</label>
		{#if card.state === "open" || card.state === "sending"}
			<button type="button" onclick={onconfirm} disabled={!actionable} class="px-gutter-lg py-gutter-xs rounded font-label text-label-lg active:translate-y-px transition-colors duration-state-change ease-out focus-visible:ring-2 focus-visible:ring-primary focus-visible:outline-none disabled:opacity-60 {card.approved ? 'bg-primary text-on-primary hover:bg-primary-container' : 'bg-error text-on-error hover:bg-error-container'}">Confirm</button>
		{/if}
		<button type="button" onclick={oncancel} disabled={card.state === "sending"} class="px-gutter-lg py-gutter-xs rounded border border-outline-variant font-label text-label-lg text-on-surface hover:border-primary focus-visible:ring-2 focus-visible:ring-primary focus-visible:outline-none disabled:opacity-60 transition-colors duration-state-change ease-out">{card.state === "open" ? "Cancel" : "Dismiss"}</button>
	</div>
	{#if nameError}<p id="approver-error" class="font-label text-label-sm text-error">Enter your name to sign the decision.</p>{/if}
	{#if status}<p role="status" class="font-label text-label-sm wrap-anywhere {card.state === 'failed' ? 'text-error' : 'text-on-surface-variant'}">{status}</p>{/if}
</div>
