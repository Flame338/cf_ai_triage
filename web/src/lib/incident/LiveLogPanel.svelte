<script lang="ts">
	import { tick } from "svelte";
	import { live } from "#lib/live.svelte.ts";
	import { clockMs, levelOf } from "./util.ts";

	let body = $state<HTMLDivElement>();
	let pinned = true;

	const levelTone = (level: string) =>
		level === "ERROR" ? "text-error" : level === "WARN" ? "text-on-secondary-container" : level === "HEALED" ? "text-tertiary" : "text-on-surface-variant";
	const connection = $derived(live.connection === "open" ? "WebSocket · stream active" : live.connection === "connecting" ? "WebSocket · connecting" : "WebSocket · reconnecting");

	function onscroll() {
		if (body) pinned = body.scrollHeight - body.scrollTop - body.clientHeight < 40;
	}

	// Follow new lines only while the reader is at the bottom.
	$effect(() => {
		void live.logs.at(-1)?.id;
		if (!pinned) return;
		tick().then(() => body && (body.scrollTop = body.scrollHeight));
	});
</script>

<section aria-label="Live logs" class="rounded-md bg-surface-container border border-outline-variant overflow-hidden flex flex-col">
	<header class="px-gutter-lg py-gutter-md bg-surface-container-low border-b border-outline-variant flex items-center justify-between gap-gutter-sm">
		<div class="flex items-center gap-gutter-sm">
			<span class="font-title text-title-sm text-on-surface">Live logs</span>
			<span class="font-mono text-mono-sm text-on-surface-variant tabular-nums">{live.logs.length} {live.logs.length === 1 ? "line" : "lines"}</span>
		</div>
		<span class="font-mono text-mono-sm text-on-surface-variant flex items-center gap-gutter-xs">
			<span class="size-2 rounded-full {live.connection === 'open' ? 'bg-tertiary' : 'bg-outline'}" aria-hidden="true"></span>
			<span class="max-md:hidden">{connection}</span>
			<span class="md:hidden">{live.connection}</span>
		</span>
	</header>
	<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
	<div bind:this={body} {onscroll} role="log" aria-label="Incident log lines" tabindex="0" class="p-gutter-lg flex flex-col gap-gutter-sm font-mono text-mono-sm max-h-[420px] overflow-y-auto focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
		{#each live.logs as line (line.id)}
			{@const level = levelOf(line.title)}
			<div class="flex items-baseline gap-gutter-md animate-smooth-reveal max-md:flex-wrap max-md:gap-x-gutter-sm">
				<span class="text-on-surface-variant tabular-nums shrink-0">{clockMs(line.createdAtMs)}</span>
				<span class="{levelTone(level)} font-medium shrink-0">{level}</span>
				<span class="text-on-surface break-words min-w-0 max-md:basis-full">{line.body}</span>
			</div>
		{:else}
			<p class="text-on-surface-variant">No incident logs. Inject a failure to start a burst.</p>
		{/each}
	</div>
</section>
