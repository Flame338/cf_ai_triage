<script lang="ts">
	/** A Drain-style template: the level, then the message with each `<*>` shown as a chip. */
	let { template }: { template: string } = $props();

	const parsed = $derived.by(() => {
		const match = /^(WARN|ERROR|INFO)\s+(.*)$/s.exec(template);
		const level = match?.[1] ?? null;
		return { level, parts: (match?.[2] ?? template).split("<*>") };
	});
</script>

<p class="font-mono text-mono-sm text-on-surface break-words">
	{#if parsed.level}<span class={["font-medium mr-gutter-xs", parsed.level === "ERROR" ? "text-error" : "text-on-secondary-container"]}>{parsed.level}</span>{/if}{#each parsed.parts as part, i (i)}{#if i > 0}<span
				class="mx-px px-1 rounded-sm bg-secondary-container text-on-secondary-container"
				title="A masked variable part">&lt;*&gt;</span
			>{/if}{part}{/each}
</p>
