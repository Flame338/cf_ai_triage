<script lang="ts">
	import "../app.css";
	import { goto } from "$app/navigation";
	import { live } from "#lib/live.svelte.ts";
	import HealthBadge from "#lib/shell/HealthBadge.svelte";
	import KillSwitch from "#lib/shell/KillSwitch.svelte";
	import SegmentedNav from "#lib/shell/SegmentedNav.svelte";
	import SimulationFooter from "#lib/shell/SimulationFooter.svelte";
	import { SHORTCUT_TYPES } from "#lib/types.ts";
	import { onMount } from "svelte";

	let { children } = $props();

	onMount(() => live.start());

	const totalDocs = $derived(live.byKind.runbook + live.byKind.postmortem + live.byKind.log);
	const connectionText = $derived(live.connection === "open" ? "live" : live.connection === "connecting" ? "connecting" : "reconnecting");

	function onkeydown(event: KeyboardEvent) {
		const target = event.target;
		if (target instanceof HTMLElement && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName))) return;
		if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
			event.preventDefault();
			void goto("/search");
			return;
		}
		if (event.metaKey || event.ctrlKey || event.altKey || live.busy) return;
		const failureType = SHORTCUT_TYPES[Number(event.key) - 1];
		if (failureType !== undefined && live.health?.status === "HEALTHY") void live.inject(failureType);
		else if (event.key.toLowerCase() === "r") void live.reset();
	}
</script>

<svelte:window {onkeydown} />

<div class="min-h-screen flex flex-col border-t-2 border-primary">
	<header class="border-b border-outline-variant bg-surface-container-low">
		<div class="hidden md:flex max-w-[1440px] mx-auto px-page-margin py-gutter-md flex-wrap items-center justify-between gap-gutter-lg">
			<a href="/" class="flex flex-col">
				<span class="font-headline text-headline-md text-on-surface tracking-tight">TRIAGE</span>
				<span class="font-label text-label-sm text-on-surface-variant" title="Everything you see is your own isolated sandbox: no other visitor can see or change it, and it is deleted after a day unused">SYSTEM INCIDENT RESOLUTION · ISOLATED VISITOR SANDBOX</span>
			</a>
			<SegmentedNav />
			<div class="flex flex-wrap items-center gap-gutter-lg">
				<div class="flex items-center gap-gutter-md text-on-surface-variant">
					<HealthBadge />
					<span class="hidden xl:inline font-label text-label-lg tabular-nums">KEDB {live.activeKnownErrors} active · {live.verifiedFixes} verified</span>
					<div class="hidden lg:flex flex-col gap-gutter-xs" title={`${live.docCount} documents in the LuxCore index`}>
						<span class="font-mono text-mono-sm tabular-nums">{live.docCount} docs · {connectionText}</span>
						<div class="w-16 h-1 rounded-full bg-surface-container-highest overflow-hidden">
							<div class={["h-full rounded-full transition-all duration-surface-enter", live.connection === "open" ? "bg-tertiary" : "bg-secondary"]} style:width={`${totalDocs === 0 ? 0 : Math.min(100, (live.docCount / totalDocs) * 100)}%`}></div>
						</div>
					</div>
				</div>
				<KillSwitch />
			</div>
		</div>

		<div class="md:hidden">
			<div class="px-gutter-lg pt-gutter-md pb-gutter-sm flex items-center justify-between gap-gutter-sm">
				<div class="flex items-center gap-gutter-sm">
					<a href="/" class="font-headline text-headline-md text-on-surface tracking-tight">TRIAGE</a>
					<HealthBadge />
				</div>
				<button
					type="button"
					aria-label="Reset your sandbox"
					disabled={live.busy}
					onclick={() => live.reset()}
					class="inline-flex items-center justify-center w-9 h-9 rounded bg-surface-container text-on-surface-variant border border-outline-variant hover:border-primary hover:text-on-surface transition-colors duration-state-change ease-out disabled:opacity-50"
				>
					<span class="material-symbols-outlined text-[18px]" aria-hidden="true">restart_alt</span>
				</button>
			</div>
			<div class="px-gutter-lg pb-gutter-sm">
				<SegmentedNav compact />
			</div>
			<div class="px-gutter-lg pb-gutter-md flex items-center justify-between gap-gutter-sm">
				<span class="font-mono text-mono-sm text-on-surface-variant tabular-nums">{live.docCount} docs · {connectionText}</span>
				<KillSwitch />
			</div>
		</div>
	</header>

	<div role="status" aria-live="polite" aria-label="Notifications" onfocusin={() => live.holdMessage(true)} onfocusout={() => live.holdMessage(false)}>
		{#if live.message}
			<div
				class={[
					"border-b border-outline-variant px-gutter-lg md:px-page-margin py-gutter-xs font-mono text-mono-sm animate-snappy-in",
					live.message.error ? "bg-error-container text-on-error-container" : "bg-surface-container-low text-on-surface-variant",
				]}
			>
				<div class="max-w-[1440px] mx-auto flex items-center justify-between gap-gutter-sm">
					<span class="wrap-anywhere">{live.message.text}</span>
					<button type="button" aria-label="Dismiss message" onclick={() => live.dismissMessage()} class="shrink-0 inline-flex items-center justify-center w-6 h-6 rounded hover:bg-surface-container focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
						<span class="material-symbols-outlined text-[16px]" aria-hidden="true">close</span>
					</button>
				</div>
			</div>
		{/if}
	</div>

	<main class="flex-1 w-full max-w-[1440px] mx-auto px-gutter-lg md:px-page-margin py-gutter-lg md:py-gutter-xl">
		{@render children()}
	</main>

	<SimulationFooter />
</div>
