<script lang="ts">
	import { api } from "#lib/api.ts";
	import TemplateText from "#lib/kedb/TemplateText.svelte";
	import { live } from "#lib/live.svelte.ts";
	import {
		FAILURE_TYPES,
		MAX_CUSTOM_BURST_LINES,
		type CustomBurstInput,
		type TemplatePreview,
	} from "#lib/types.ts";

	const EXAMPLE_LINES = [
		"2026-12-18T12:00:00.000Z ERROR custom-service: checkout worker timed out after 15000ms calling 10.0.4.12:8080",
		"2026-12-18T12:00:03.000Z ERROR custom-service: checkout worker timed out after 18500ms calling 10.0.4.19:8080",
		"2026-12-18T12:00:06.000Z WARN custom-service: retry queue depth reached 240 items on shard-02",
	].join("\n");

	let service = $state("custom-service");
	let failureTypeRaw = $state("");
	let linesText = $state("");
	let busy = $state(false);
	let error = $state("");
	let preview = $state<TemplatePreview | null>(null);
	let injected = $state<{ burst: number; lines: number } | null>(null);

	const failureType = $derived(FAILURE_TYPES.find((f) => f === failureTypeRaw) ?? null);

	function loadExample() {
		service = "custom-service";
		failureTypeRaw = "";
		linesText = EXAMPLE_LINES;
		error = "";
		preview = null;
		injected = null;
	}

	function buildInput(): CustomBurstInput | null {
		const trimmedService = service.trim();
		if (trimmedService === "") {
			error = "Service name is required.";
			return null;
		}
		const lines = linesText
			.split(/\r?\n/)
			.map((line) => line.trim())
			.filter(Boolean);
		if (lines.length === 0 || lines.length > MAX_CUSTOM_BURST_LINES) {
			error = `Provide 1 to ${MAX_CUSTOM_BURST_LINES} non-blank log lines.`;
			return null;
		}
		return { service: trimmedService, lines, failureType };
	}

	async function runPreview() {
		error = "";
		const input = buildInput();
		if (!input) return;
		busy = true;
		try {
			preview = await api.previewBurst(input);
		} catch (e) {
			preview = null;
			error = e instanceof Error ? e.message : String(e);
		} finally {
			busy = false;
		}
	}

	async function inject() {
		error = "";
		injected = null;
		const input = buildInput();
		if (!input) return;
		busy = true;
		try {
			const result = await api.injectCustomBurst(input);
			await live.loadAll();
			injected = { burst: result.burst, lines: result.lines };
		} catch (e) {
			error = e instanceof Error ? e.message : String(e);
		} finally {
			busy = false;
		}
	}

	const matchedKnownError = $derived(
		preview?.match.hit ? live.knownErrors.find((ke) => preview?.match.hit && ke.id === preview.match.entry.id) : undefined,
	);
</script>

<section aria-label="Custom incident playground" class="p-gutter-lg rounded-md bg-surface-container border border-outline-variant flex flex-col gap-gutter-md">
	<div class="flex flex-wrap items-center justify-between gap-gutter-sm">
		<div class="flex flex-col gap-gutter-xs">
			<h2 class="font-title text-title-sm text-on-surface">Custom incident playground</h2>
			<p class="font-body text-body-md text-on-surface-variant">Paste synthetic log lines, preview the Drain-style templates and KEDB match, then inject them as an active incident.</p>
		</div>
		<button
			type="button"
			onclick={loadExample}
			class="px-gutter-md py-gutter-xs rounded bg-surface-container-low border border-outline-variant font-label text-label-sm text-on-surface hover:border-primary focus-visible:ring-2 focus-visible:ring-primary"
		>
			Load example burst
		</button>
	</div>

	<div class="grid grid-cols-1 md:grid-cols-2 gap-gutter-md">
		<div class="flex flex-col gap-gutter-xs">
			<label for="pg-service" class="font-label text-label-sm text-on-surface-variant">Service name</label>
			<input
				id="pg-service"
				bind:value={service}
				type="text"
				placeholder="custom-service"
				class="w-full px-gutter-md py-gutter-xs rounded bg-surface-container-low text-on-surface border border-outline-variant font-mono text-mono-sm focus:outline-none focus:border-primary focus-visible:ring-2 focus-visible:ring-primary"
			/>
		</div>
		<div class="flex flex-col gap-gutter-xs">
			<label for="pg-failure" class="font-label text-label-sm text-on-surface-variant">Failure type (optional)</label>
			<select
				id="pg-failure"
				bind:value={failureTypeRaw}
				class="px-gutter-md py-gutter-xs rounded bg-surface-container-low text-on-surface border border-outline-variant font-mono text-mono-sm focus:outline-none focus:border-primary focus-visible:ring-2 focus-visible:ring-primary"
			>
				<option value="">None</option>
				{#each FAILURE_TYPES as ft (ft)}
					<option value={ft}>{ft}</option>
				{/each}
			</select>
		</div>
	</div>

	<div class="flex flex-col gap-gutter-xs">
		<label for="pg-lines" class="font-label text-label-sm text-on-surface-variant">Log lines (1 to {MAX_CUSTOM_BURST_LINES}, one per line)</label>
		<textarea
			id="pg-lines"
			bind:value={linesText}
			rows={5}
			placeholder="ERROR checkout worker timed out after 15000ms calling 10.0.4.12:8080"
			class="w-full px-gutter-md py-gutter-sm rounded bg-surface-container-low text-on-surface placeholder:text-outline border border-outline-variant font-mono text-mono-sm focus:outline-none focus:border-primary focus-visible:ring-2 focus-visible:ring-primary"
		></textarea>
	</div>

	{#if error}
		<p role="alert" class="font-body text-body-md text-error">{error}</p>
	{/if}

	<div class="flex flex-wrap items-center gap-gutter-sm">
		<button
			type="button"
			disabled={busy}
			onclick={runPreview}
			class="px-gutter-lg py-gutter-xs rounded bg-surface-container-low border border-outline-variant text-on-surface font-label text-label-lg hover:border-primary disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-primary"
		>
			Preview templates
		</button>
		<button
			type="button"
			disabled={busy}
			onclick={inject}
			class="px-gutter-lg py-gutter-xs rounded bg-primary text-on-primary font-label text-label-lg hover:bg-primary-container disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-primary transition-colors duration-state-change ease-out"
		>
			Inject custom incident
		</button>
	</div>

	{#if injected}
		<div role="status" class="p-gutter-md rounded bg-surface-container-low border border-primary flex flex-wrap items-center justify-between gap-gutter-sm">
			<span class="font-mono text-mono-sm text-on-surface">
				Burst {injected.burst}: {injected.lines} custom log line{injected.lines === 1 ? "" : "s"} injected.
			</span>
			<a href="/" class="font-label text-label-lg text-primary underline hover:text-primary-container">Open Incident view →</a>
		</div>
	{/if}

	{#if preview}
		<div aria-label="Template preview" class="p-gutter-md rounded bg-surface-container-low border border-outline-variant flex flex-col gap-gutter-md">
			<div class="flex flex-col gap-gutter-xs">
				<h3 class="font-label text-label-lg text-on-surface">Extracted templates ({preview.templates.length})</h3>
				{#if preview.templates.length === 0}
					<p class="font-body text-body-md text-on-surface-variant">No WARN or ERROR templates extracted (INFO lines are ignored by KEDB fingerprinting).</p>
				{:else}
					<ul class="flex flex-col gap-gutter-xs">
						{#each preview.templates as tpl (tpl)}
							<li class="p-gutter-sm rounded bg-surface-container border border-outline-variant">
								<TemplateText template={tpl} />
							</li>
						{/each}
					</ul>
				{/if}
			</div>

			<div class="flex flex-col gap-gutter-xs">
				<h3 class="font-label text-label-lg text-on-surface">KEDB dry-run verdict</h3>
				{#if preview.match.hit}
					<p class="font-mono text-mono-sm text-tertiary">
						Fast-path hit: matches {preview.match.entry.id}
						{#if matchedKnownError}({matchedKnownError.actionId}){/if}
						· jaccard {(preview.match.overlap.jaccard * 100).toFixed(0)}%, containment {(preview.match.overlap.containment * 100).toFixed(0)}%
					</p>
				{:else}
					<p class="font-mono text-mono-sm text-on-surface-variant">
						Slow path (LuxCore + Llama): {preview.match.reason}{#if preview.match.best} (best {preview.match.best.id}: jaccard {(preview.match.best.overlap.jaccard * 100).toFixed(0)}%){/if}
					</p>
				{/if}
			</div>
		</div>
	{/if}
</section>
