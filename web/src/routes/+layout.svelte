<script lang="ts">
	import Icon from "#lib/components/Icon.svelte";
	import "../app.css";
	import { goto } from "$app/navigation";
	import { live } from "#lib/live.svelte.ts";
	import HealthBadge from "#lib/shell/HealthBadge.svelte";
	import KillSwitch from "#lib/shell/KillSwitch.svelte";
	import McpConnect from "#lib/shell/McpConnect.svelte";
	import SegmentedNav from "#lib/shell/SegmentedNav.svelte";
	import { actionKeyLabel, actionKeyOf } from "#lib/shell/nav.ts";
	import ShortcutsDialog from "#lib/shell/ShortcutsDialog.svelte";
	import { Popover, PopoverContent, PopoverTrigger } from "@ui-sdk/svelte/popover";
	import { SHORTCUT_TYPES } from "#lib/types.ts";
	import { onMount } from "svelte";

	let { children } = $props();
	let shortcutsOpen = $state(false);

	onMount(() => {
		document.getElementById("boot")?.remove();
		live.start();
	});

	const totalDocs = $derived(live.byKind.runbook + live.byKind.postmortem + live.byKind.log);
	const iconButton = "inline-flex items-center justify-center w-9 h-9 rounded bg-surface-container text-on-surface-variant border border-outline-variant hover:border-primary hover:text-on-surface transition-colors duration-state-change ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50";
	const connectionText = $derived(live.connection === "open" ? "live" : live.connection === "connecting" ? "connecting" : "reconnecting");

	function onkeydown(event: KeyboardEvent) {
		const target = event.target;
		if (target instanceof HTMLElement && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName))) return;
		if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
			event.preventDefault();
			void goto("/search");
			return;
		}
		const key = actionKeyOf(event);
		if (key === "/") {
			event.preventDefault();
			shortcutsOpen = true;
			return;
		}
		if (key === null || live.busy) return;
		const failureType = SHORTCUT_TYPES[Number(key) - 1];
		if (failureType !== undefined && live.health?.status === "HEALTHY") {
			event.preventDefault();
			void live.inject(failureType);
		} else if (key === "R") {
			event.preventDefault();
			void live.reset();
		}
	}
</script>

<svelte:window {onkeydown} />

{#snippet resetButton(compact: boolean)}
	<button
		type="button"
		disabled={live.busy}
		aria-label={compact ? "Reset Sandbox" : undefined}
		title={`Clears your sandbox's incident logs and chat and returns it to HEALTHY; keeps its KEDB and learned postmortems. Other visitors are not affected (${actionKeyLabel("R")})`}
		onclick={() => live.reset()}
		class={compact ? iconButton : "inline-flex items-center gap-gutter-xs px-gutter-md py-gutter-xs rounded border border-outline-variant bg-surface-container text-on-surface-variant font-label text-label-lg hover:border-primary hover:text-on-surface transition-colors duration-state-change ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50"}
	>
		<Icon name="restart_alt" size={18} />
		{#if !compact}Reset Sandbox{/if}
	</button>
{/snippet}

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
					<div class="hidden lg:flex flex-col gap-gutter-xs" title={`${live.byKind.runbook} runbooks, ${live.byKind.postmortem} postmortems and ${live.byKind.log} log lines in the LuxCore index`}>
						<span class="font-mono text-mono-sm tabular-nums">{live.docCount} indexed · {connectionText}</span>
						<div class="w-16 h-1 rounded-full bg-surface-container-highest overflow-hidden">
							<div class={["h-full rounded-full transition-all duration-surface-enter", live.connection === "open" ? "bg-tertiary" : "bg-secondary"]} style:width={`${totalDocs === 0 ? 0 : Math.min(100, (live.docCount / totalDocs) * 100)}%`}></div>
						</div>
					</div>
				</div>
				<KillSwitch />
				<McpConnect />
				{@render resetButton(false)}
				<a href="https://github.com/Flame338/cf_ai_triage" target="_blank" rel="noopener" title="Source code and PROMPTS.md" class="font-label text-label-lg text-on-surface-variant underline decoration-outline-variant underline-offset-4 hover:text-on-surface hover:decoration-primary rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">GitHub</a>
			</div>
		</div>

		<div class="md:hidden px-gutter-lg py-gutter-sm flex flex-col gap-gutter-sm">
			<div class="flex items-center justify-between gap-gutter-sm">
				<div class="flex items-center gap-gutter-sm">
					<a href="/" class="font-headline text-headline-md text-on-surface tracking-tight">TRIAGE</a>
					<HealthBadge />
				</div>
				<div class="flex items-center gap-gutter-xs">
					{@render resetButton(true)}
					<Popover>
						<PopoverTrigger aria-label="Sandbox settings" class={iconButton}>
							<Icon name="more_vert" size={18} />
						</PopoverTrigger>
						<PopoverContent class="m-0 p-gutter-md rounded-md bg-surface-container border border-outline-variant shadow-lg flex flex-col gap-gutter-sm">
							<KillSwitch />
							<McpConnect />
							<span class="font-mono text-mono-sm text-on-surface-variant tabular-nums">{live.docCount} indexed · {connectionText}</span>
							<span class="font-label text-label-sm text-on-surface-variant">KEDB {live.activeKnownErrors} active · {live.verifiedFixes} verified</span>
						</PopoverContent>
					</Popover>
				</div>
			</div>
			<SegmentedNav compact />
		</div>
	</header>

	<div role="status" aria-live="polite" aria-label="Notifications" onfocusin={() => live.holdMessage(true)} onfocusout={() => live.holdMessage(false)} class="fixed inset-x-0 bottom-0 z-40 flex justify-center p-gutter-md pointer-events-none">
		{#if live.message}
			<div
				class={[
					"pointer-events-auto w-full max-w-[40rem] rounded-md border border-outline-variant shadow-lg px-gutter-md py-gutter-xs font-mono text-mono-sm animate-snappy-in",
					live.message.error ? "bg-error-container text-on-error-container" : "bg-surface-container text-on-surface-variant",
				]}
			>
				<div class="flex items-center justify-between gap-gutter-sm">
					<span class="wrap-anywhere">{live.message.text}</span>
					<button type="button" aria-label="Dismiss message" onclick={() => live.dismissMessage()} class="shrink-0 inline-flex items-center justify-center w-6 h-6 rounded hover:bg-surface-container focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
						<Icon name="close" size={16} />
					</button>
				</div>
			</div>
		{/if}
	</div>

	<main class="flex-1 w-full max-w-[1440px] mx-auto px-gutter-lg md:px-page-margin py-gutter-lg md:py-gutter-xl">
		{@render children()}
	</main>

	<ShortcutsDialog bind:open={shortcutsOpen} />
</div>
