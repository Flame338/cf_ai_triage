<script lang="ts">
	import type { Snippet } from "svelte";
	import { tick } from "svelte";

	interface Props {
		open: boolean;
		/** Eyebrow word before the id, e.g. "POSTMORTEM". */
		label?: string;
		/** Document or known-error id shown in the eyebrow. */
		id: string;
		title: string;
		/** Chips or one-line facts under the header. */
		meta?: Snippet;
		/** The body. */
		children: Snippet;
		footer?: Snippet;
		onclose: () => void;
	}

	let { open, label = "POSTMORTEM", id, title, meta, children, footer, onclose }: Props = $props();

	let panel = $state<HTMLElement>();
	let opener: HTMLElement | null = null;

	$effect(() => {
		if (!open) return;
		opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
		void tick().then(() => panel?.focus());
		return () => {
			const back = opener;
			opener = null;
			if (back?.isConnected) back.focus();
		};
	});

	function onkeydown(event: KeyboardEvent) {
		if (!open) return;
		if (event.key === "Escape") {
			event.preventDefault();
			onclose();
			return;
		}
		if (event.key !== "Tab" || !panel) return;
		const focusable = [...panel.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), input, textarea, select, [tabindex]:not([tabindex="-1"])')];
		if (focusable.length === 0) {
			event.preventDefault();
			panel.focus();
			return;
		}
		const first = focusable[0];
		const last = focusable[focusable.length - 1];
		if (event.shiftKey && (document.activeElement === first || document.activeElement === panel)) {
			event.preventDefault();
			last.focus();
		} else if (!event.shiftKey && document.activeElement === last) {
			event.preventDefault();
			first.focus();
		}
	}
</script>

<svelte:window {onkeydown} />

{#if open}
	<div class="fixed inset-0 z-50 flex flex-col justify-end md:flex-row bg-primary/20">
		<button type="button" tabindex="-1" aria-label="Close" onclick={onclose} class="flex-1 cursor-default"></button>
		<div
			bind:this={panel}
			role="dialog"
			aria-modal="true"
			aria-labelledby="drawer-title"
			tabindex="-1"
			class="w-full md:max-w-lg max-h-[85vh] md:max-h-none md:h-full rounded-t-md md:rounded-none bg-surface-container border-t md:border-t-0 md:border-l border-outline-variant flex flex-col overflow-y-auto animate-sheet-up md:animate-drawer-right outline-none"
		>
			<div class="pt-gutter-sm flex justify-center md:hidden" aria-hidden="true">
				<div class="w-10 h-1 rounded-full bg-outline-variant"></div>
			</div>
			<header class="px-gutter-lg md:px-gutter-xl py-gutter-md md:py-gutter-lg bg-surface-container-low border-b border-outline-variant flex items-start justify-between gap-gutter-md">
				<div class="flex flex-col gap-gutter-xs min-w-0">
					<span class="font-mono text-mono-sm text-on-surface-variant break-all">{label} · {id}</span>
					<h2 id="drawer-title" class="font-title text-title-sm md:font-headline md:text-headline-md text-on-surface text-pretty">{title}</h2>
				</div>
				<button
					type="button"
					aria-label="Close"
					onclick={onclose}
					class="inline-flex items-center justify-center w-9 h-9 rounded bg-surface-container text-on-surface-variant border border-outline-variant hover:border-primary hover:text-on-surface active:translate-y-px focus-visible:outline-2 focus-visible:outline-primary transition-colors duration-state-change ease-out shrink-0"
				>
					<span class="material-symbols-outlined text-[18px]" aria-hidden="true">close</span>
				</button>
			</header>
			<div class="p-gutter-lg md:p-gutter-xl flex flex-col gap-gutter-lg flex-1">
				{#if meta}{@render meta()}{/if}
				{@render children()}
			</div>
			<footer class="px-gutter-lg md:px-gutter-xl py-gutter-md md:py-gutter-lg bg-surface-container-low border-t border-outline-variant flex flex-wrap items-center justify-between gap-gutter-md">
				{#if footer}{@render footer()}{/if}
				<button
					type="button"
					onclick={onclose}
					class="ml-auto px-gutter-lg py-gutter-sm rounded bg-primary text-on-primary font-label text-label-lg hover:bg-primary-container active:translate-y-px focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary transition-colors duration-state-change ease-out"
				>
					Done
				</button>
			</footer>
		</div>
	</div>
{/if}
