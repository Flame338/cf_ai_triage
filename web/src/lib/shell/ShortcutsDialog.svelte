<script lang="ts">
	import Icon from "#lib/components/Icon.svelte";
	import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@ui-sdk/svelte/dialog";
	import { SHORTCUT_TYPES } from "#lib/types.ts";
	import { SEARCH_KEY, actionKeyLabel } from "./nav.ts";

	let { open = $bindable(false) }: { open?: boolean } = $props();

	const KEYS = [
		...SHORTCUT_TYPES.map((failureType, i) => ({
			key: actionKeyLabel(String(i + 1)),
			what:
				failureType === "bad_config_deploy"
					? "Break the real app"
					: failureType === "corrupted_price_cache"
						? "Poison real cache"
						: failureType === "upstream_discounts_outage"
							? "Break upstream"
							: failureType === "silent_pricing_bug"
								? "Inject silent bug"
								: `Inject ${failureType}`,
		})),
		{ key: actionKeyLabel("R"), what: "Reset Sandbox" },
		{ key: SEARCH_KEY, what: "Search" },
		{ key: actionKeyLabel("/"), what: "Show these shortcuts" },
	];
</script>

<Dialog bind:open>
	<DialogBackdrop class="fixed inset-0 bg-inverse-surface/40" />
	<DialogContent class="fixed left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 m-0 w-[min(24rem,calc(100vw-2rem))] p-gutter-lg rounded-md bg-surface-container border border-outline-variant shadow-lg flex flex-col gap-gutter-md">
		<div class="flex items-start justify-between gap-gutter-md">
			<div class="flex flex-col gap-gutter-xs">
				<DialogTitle class="font-title text-title-sm text-on-surface">Keyboard shortcuts</DialogTitle>
				<DialogDescription class="font-body text-body-md text-on-surface-variant">Failures inject only while the sandbox is HEALTHY.</DialogDescription>
			</div>
			<DialogClose aria-label="Close" class="shrink-0 inline-flex items-center justify-center rounded text-on-surface-variant hover:text-on-surface hover:bg-surface-container-high focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
				<Icon name="close" size={18} />
			</DialogClose>
		</div>
		<dl class="grid grid-cols-[auto_1fr] gap-x-gutter-md gap-y-gutter-sm items-center">
			{#each KEYS as k (k.key)}
				<dt><kbd class="px-gutter-xs py-0.5 rounded-sm bg-surface-container-low border border-outline-variant font-mono text-mono-sm text-on-surface">{k.key}</kbd></dt>
				<dd class="font-mono text-mono-sm text-on-surface-variant">{k.what}</dd>
			{/each}
		</dl>
	</DialogContent>
</Dialog>
