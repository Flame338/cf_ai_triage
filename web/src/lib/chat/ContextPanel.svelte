<script lang="ts">
	import { live } from "#lib/live.svelte.ts";
	import { runLabel, shortId } from "#lib/incident/util.ts";

	const run = $derived(live.runs[0] ?? null);
	const rows = $derived([
		["Health", live.health?.status ?? "unknown"],
		["Failure type", live.health?.failureType ?? "none"],
		["Latest run", run ? shortId(run.id) : "none yet", run?.id],
		["Run status", run ? runLabel(run) : "—"],
		["Run path", run ? (run.path === "kedb" ? "KEDB fast path" : run.path === "llama" ? "LuxCore + Llama slow path" : "not chosen yet") : "—"],
		["Known errors", `${live.activeKnownErrors} active of ${live.knownErrors.length}`],
		["Verified fixes", String(live.verifiedFixes)],
		["Indexed documents", String(live.docCount)],
	]);
</script>

<section aria-label="Grounded context" class="p-gutter-lg rounded-md bg-surface-container border border-outline-variant flex flex-col gap-gutter-md">
	<div class="flex items-center justify-between">
		<h2 class="font-label text-label-lg text-on-surface">Grounded context</h2>
		<span class="px-gutter-sm py-gutter-xs rounded-sm bg-tertiary-container text-on-tertiary-container font-label text-label-sm">Live Durable Object</span>
	</div>
	<dl class="divide-y divide-outline-variant">
		{#each rows as [label, value, title] (label)}
			<div class="py-gutter-sm flex items-center justify-between gap-gutter-sm">
				<dt class="font-mono text-mono-sm text-on-surface">{label}</dt>
				<dd class="font-mono text-mono-sm text-on-surface-variant text-right break-all" {title}>{value}</dd>
			</div>
		{/each}
	</dl>
</section>
