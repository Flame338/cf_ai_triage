<script lang="ts">
	import { onMount } from "svelte";
	import { api } from "#lib/api.ts";
	import { live } from "#lib/live.svelte.ts";
	import {
		CUSTOM_RUNBOOK_PREFIX,
		FAILURE_TYPES,
		MAX_CUSTOM_RUNBOOKS,
		MAX_RUNBOOK_BODY,
		MAX_RUNBOOK_TITLE,
		type Document,
	} from "#lib/types.ts";

	let {
		onchanged,
		editRequest = null,
		refreshKey = 0,
	}: {
		onchanged: () => void | Promise<void>;
		editRequest?: { id: string; seq: number } | null;
		refreshKey?: number;
	} = $props();

	let customRunbooks = $state<Document[]>([]);
	let loading = $state(true);
	let saving = $state(false);
	let editingId = $state<string | null>(null);
	let title = $state("");
	let failureTypeRaw = $state("");
	let body = $state("");
	let formError = $state("");
	let statusNote = $state("");
	let titleInput = $state<HTMLInputElement>();

	const failureType = $derived(FAILURE_TYPES.find((f) => f === failureTypeRaw) ?? null);
	const atQuota = $derived(editingId === null && customRunbooks.length >= MAX_CUSTOM_RUNBOOKS);

	async function loadRunbooks() {
		try {
			const data = await api.runbooks();
			customRunbooks = data.runbooks.filter((rb) => rb.id.startsWith(CUSTOM_RUNBOOK_PREFIX));
		} catch (e) {
			formError = e instanceof Error ? e.message : String(e);
		} finally {
			loading = false;
		}
	}

	onMount(() => {
		void loadRunbooks();
	});

	$effect(() => {
		refreshKey;
		live.docCount;
		void loadRunbooks();
	});

	let lastEditSeq = 0;
	$effect(() => {
		if (!editRequest || editRequest.seq === lastEditSeq) return;
		lastEditSeq = editRequest.seq;
		const existing = customRunbooks.find((rb) => rb.id === editRequest.id);
		if (existing) {
			startEdit(existing);
		} else {
			void api.document(editRequest.id).then((doc) => {
				if (doc.kind === "runbook" && doc.id.startsWith(CUSTOM_RUNBOOK_PREFIX)) startEdit(doc);
			}).catch(() => {});
		}
	});

	function startEdit(rb: Document) {
		editingId = rb.id;
		title = rb.title;
		failureTypeRaw = rb.failureType ?? "";
		body = rb.body;
		formError = "";
		statusNote = "";
		titleInput?.focus();
	}

	function resetForm() {
		editingId = null;
		title = "";
		failureTypeRaw = "";
		body = "";
		formError = "";
	}

	async function submit(event: SubmitEvent) {
		event.preventDefault();
		formError = "";
		statusNote = "";
		const trimmedTitle = title.trim();
		const trimmedBody = body.trim();
		if (trimmedTitle === "" || trimmedTitle.length > MAX_RUNBOOK_TITLE) {
			formError = `Title must be 1 to ${MAX_RUNBOOK_TITLE} characters.`;
			return;
		}
		if (trimmedBody === "" || trimmedBody.length > MAX_RUNBOOK_BODY) {
			formError = `Body must be 1 to ${MAX_RUNBOOK_BODY} characters.`;
			return;
		}
		saving = true;
		try {
			const input = { title: trimmedTitle, body: trimmedBody, failureType };
			if (editingId !== null) {
				const { runbook } = await api.updateRunbook(editingId, input);
				statusNote = `Updated ${runbook.id}.`;
			} else {
				const { runbook } = await api.createRunbook(input);
				statusNote = `Created ${runbook.id}.`;
			}
			resetForm();
			await loadRunbooks();
			await live.loadAll();
			await onchanged();
		} catch (e) {
			formError = e instanceof Error ? e.message : String(e);
		} finally {
			saving = false;
		}
	}

	async function removeOne(id: string) {
		formError = "";
		statusNote = "";
		saving = true;
		try {
			await api.deleteRunbook(id);
			if (editingId === id) resetForm();
			statusNote = `Deleted ${id}.`;
			await loadRunbooks();
			await live.loadAll();
			await onchanged();
		} catch (e) {
			formError = e instanceof Error ? e.message : String(e);
		} finally {
			saving = false;
		}
	}

	async function clearAll() {
		formError = "";
		statusNote = "";
		saving = true;
		try {
			const { deleted } = await api.clearRunbooks();
			resetForm();
			statusNote = `Deleted ${deleted} custom runbook${deleted === 1 ? "" : "s"}.`;
			await loadRunbooks();
			await live.loadAll();
			await onchanged();
		} catch (e) {
			formError = e instanceof Error ? e.message : String(e);
		} finally {
			saving = false;
		}
	}
</script>

<section aria-label="Custom runbook editor" class="p-gutter-lg rounded-md bg-surface-container border border-outline-variant flex flex-col gap-gutter-md">
	<div class="flex flex-wrap items-center justify-between gap-gutter-sm">
		<div class="flex flex-col gap-gutter-xs">
			<h2 class="font-title text-title-sm text-on-surface">Custom runbooks</h2>
			<p class="font-body text-body-md text-on-surface-variant">Create or edit sandbox runbooks indexed live in LuxCore and cited during triage.</p>
		</div>
		<span class="px-gutter-sm py-gutter-xs rounded-sm bg-surface-container-low border border-outline-variant font-mono text-mono-sm text-on-surface-variant tabular-nums">
			{customRunbooks.length} / {MAX_CUSTOM_RUNBOOKS} custom
		</span>
	</div>

	<form onsubmit={submit} class="p-gutter-md rounded bg-surface-container-low border border-outline-variant flex flex-col gap-gutter-md">
		<div class="flex flex-wrap items-center justify-between gap-gutter-sm">
			<h3 class="font-label text-label-lg text-on-surface">
				{editingId ? `Editing ${editingId}` : "New custom runbook"}
			</h3>
			{#if editingId}
				<button type="button" onclick={resetForm} class="font-label text-label-sm text-on-surface-variant underline hover:text-on-surface">Cancel edit</button>
			{/if}
		</div>

		<div class="grid grid-cols-1 md:grid-cols-[1fr_auto] gap-gutter-md">
			<div class="flex flex-col gap-gutter-xs">
				<label for="rb-title" class="font-label text-label-sm text-on-surface-variant">Runbook title</label>
				<input
					id="rb-title"
					bind:this={titleInput}
					bind:value={title}
					type="text"
					maxlength={MAX_RUNBOOK_TITLE}
					placeholder="e.g. Custom checkout worker stall mitigation"
					class="w-full px-gutter-md py-gutter-xs rounded bg-surface-container text-on-surface placeholder:text-outline border border-outline-variant font-body text-body-md focus:outline-none focus:border-primary focus-visible:ring-2 focus-visible:ring-primary"
				/>
			</div>
			<div class="flex flex-col gap-gutter-xs">
				<label for="rb-failure" class="font-label text-label-sm text-on-surface-variant">Failure type (optional)</label>
				<select
					id="rb-failure"
					bind:value={failureTypeRaw}
					class="px-gutter-md py-gutter-xs rounded bg-surface-container text-on-surface border border-outline-variant font-mono text-mono-sm focus:outline-none focus:border-primary focus-visible:ring-2 focus-visible:ring-primary"
				>
					<option value="">None (any failure)</option>
					{#each FAILURE_TYPES as ft (ft)}
						<option value={ft}>{ft}</option>
					{/each}
				</select>
			</div>
		</div>

		<div class="flex flex-col gap-gutter-xs">
			<label for="rb-body" class="font-label text-label-sm text-on-surface-variant">Runbook steps and symptoms</label>
			<textarea
				id="rb-body"
				bind:value={body}
				rows={4}
				maxlength={MAX_RUNBOOK_BODY}
				placeholder="Symptoms, diagnostic checks, and remediation steps (e.g. rollback_last_deploy)..."
				class="w-full px-gutter-md py-gutter-sm rounded bg-surface-container text-on-surface placeholder:text-outline border border-outline-variant font-mono text-mono-sm focus:outline-none focus:border-primary focus-visible:ring-2 focus-visible:ring-primary"
			></textarea>
		</div>

		{#if formError}
			<p role="alert" class="font-body text-body-md text-error">{formError}</p>
		{/if}
		{#if statusNote}
			<p aria-live="polite" class="font-mono text-mono-sm text-tertiary">{statusNote}</p>
		{/if}

		<div class="flex flex-wrap items-center gap-gutter-sm">
			<button
				type="submit"
				disabled={saving || atQuota}
				class="px-gutter-lg py-gutter-xs rounded bg-primary text-on-primary font-label text-label-lg hover:bg-primary-container disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-primary transition-colors duration-state-change ease-out"
			>
				{editingId ? "Save runbook" : "Create runbook"}
			</button>
			{#if atQuota}
				<span class="font-body text-body-sm text-on-surface-variant">Quota of {MAX_CUSTOM_RUNBOOKS} reached; edit or delete an existing custom runbook.</span>
			{/if}
		</div>
	</form>

	<div class="flex flex-col gap-gutter-sm">
		<div class="flex flex-wrap items-center justify-between gap-gutter-sm">
			<h3 class="font-label text-label-lg text-on-surface-variant">Saved custom runbooks</h3>
			{#if customRunbooks.length > 0}
				<button
					type="button"
					disabled={saving}
					onclick={clearAll}
					class="px-gutter-md py-gutter-xs rounded border border-error text-error font-label text-label-sm hover:bg-error-container hover:text-on-error-container disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-error"
				>
					Reset custom runbooks
				</button>
			{/if}
		</div>

		{#if loading}
			<p class="font-body text-body-md text-on-surface-variant">Loading custom runbooks…</p>
		{:else if customRunbooks.length === 0}
			<p class="p-gutter-md rounded bg-surface-container-low border border-dashed border-outline-variant font-body text-body-md text-on-surface-variant">No custom runbooks yet. Create one above to index it immediately in LuxCore.</p>
		{:else}
			<ul class="flex flex-col gap-gutter-sm">
				{#each customRunbooks as rb (rb.id)}
					<li class="p-gutter-md rounded bg-surface-container-low border border-outline-variant flex flex-col gap-gutter-xs">
						<div class="flex flex-wrap items-center justify-between gap-gutter-sm">
							<div class="flex flex-wrap items-center gap-gutter-xs min-w-0">
								<span class="px-gutter-sm py-gutter-xs rounded-sm bg-secondary-container text-on-secondary-container font-label text-label-sm">custom</span>
								<code class="font-mono text-mono-sm text-on-surface-variant">{rb.id}</code>
								{#if rb.failureType}
									<span class="px-gutter-sm py-gutter-xs rounded-sm bg-surface-container border border-outline-variant font-mono text-mono-sm text-on-surface-variant">{rb.failureType}</span>
								{/if}
							</div>
							<div class="flex items-center gap-gutter-md">
								<button type="button" disabled={saving} onclick={() => startEdit(rb)} class="font-label text-label-sm text-on-surface underline hover:text-primary disabled:opacity-50">Edit</button>
								<button type="button" disabled={saving} onclick={() => removeOne(rb.id)} class="font-label text-label-sm text-error hover:underline disabled:opacity-50">Delete</button>
							</div>
						</div>
						<p class="font-title text-title-sm text-on-surface">{rb.title}</p>
						<p class="font-body text-body-md text-on-surface-variant line-clamp-2">{rb.body}</p>
					</li>
				{/each}
			</ul>
		{/if}
	</div>
</section>
