<script lang="ts">
	import type { ActionDiffPreview } from "#lib/types.ts";

	let { diff }: { diff: ActionDiffPreview } = $props();

	const lineClass = {
		context: "text-on-surface-variant",
		removed: "bg-error-container text-on-error-container",
		added: "bg-tertiary-container text-on-tertiary-container",
	} as const;

	const prefix = {
		context: " ",
		removed: "-",
		added: "+",
	} as const;
</script>

<div class="rounded border border-outline-variant bg-surface-container-low overflow-hidden flex flex-col">
	<div class="px-gutter-md py-gutter-sm flex flex-wrap items-center justify-between gap-gutter-xs border-b border-outline-variant">
		<span class="font-label text-label-sm text-on-surface-variant">Planned change preview</span>
		<span class="font-mono text-mono-sm text-on-surface">{diff.beforeLabel} → {diff.afterLabel}</span>
	</div>
	<p class="px-gutter-md py-gutter-xs font-body text-body-md text-on-surface-variant text-pretty">{diff.summary}</p>
	<div role="region" aria-label="Planned change diff" class="max-h-56 overflow-auto border-t border-outline-variant bg-surface-container font-mono text-mono-sm">
		<pre class="m-0 py-gutter-xs">{#each diff.lines as line, i (i)}<div class="px-gutter-md whitespace-pre-wrap break-all {lineClass[line.kind]}">{prefix[line.kind]} {line.text}</div>{/each}</pre>
	</div>
</div>
