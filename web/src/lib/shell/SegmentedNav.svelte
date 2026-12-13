<script lang="ts">
	import { page } from "$app/state";
	import { isCurrent, VIEWS } from "./nav.ts";

	let { compact = false }: { compact?: boolean } = $props();
</script>

<nav
	aria-label="Console views"
	class={[
		"items-stretch rounded-sm border border-outline-variant bg-surface-container divide-x divide-outline-variant overflow-hidden",
		compact ? "flex overflow-x-auto" : "inline-flex",
	]}
>
	{#each VIEWS as view (view.href)}
		{@const current = isCurrent(view, page.url.pathname)}
		<a
			href={view.href}
			aria-current={current ? "page" : undefined}
			class={[
				"flex items-center transition-colors duration-state-change ease-out",
				compact ? "flex-1 min-w-fit px-gutter-sm py-gutter-xs justify-center gap-gutter-xs shrink-0" : "px-gutter-lg py-gutter-sm gap-gutter-sm",
				current ? "bg-primary text-on-primary" : "bg-surface-container text-on-surface-variant hover:bg-surface-container-low hover:text-on-surface",
			]}
		>
			{#if current}<span class="w-1.5 h-1.5 rounded-full bg-tertiary shrink-0" aria-hidden="true"></span>{/if}
			<span class={["font-mono text-mono-sm tabular-nums", current && "opacity-80"]}>{view.num}</span>
			<span class={["font-label tracking-wider", compact ? "text-label-sm" : "text-label-lg"]}>{view.label}</span>
			{#if view.kbd && !compact}
				<kbd class="px-gutter-xs py-0.5 rounded-sm bg-surface-container-low border border-outline-variant font-mono text-mono-sm text-on-surface-variant">{view.kbd}</kbd>
			{/if}
		</a>
	{/each}
</nav>
