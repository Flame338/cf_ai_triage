<script lang="ts">
	import { api } from "#lib/api.ts";
	import Icon from "#lib/components/Icon.svelte";
	import type { McpConfig } from "#lib/types.ts";
	import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@ui-sdk/svelte/dialog";

	let open = $state(false);
	let loading = $state(false);
	let error = $state<string | null>(null);
	let config = $state<McpConfig | null>(null);
	let copiedUrl = $state(false);
	let copiedConfig = $state(false);

	const snippet = $derived(
		config === null ? "" : JSON.stringify({ mcpServers: { [config.serverName]: { url: config.url } } }, null, 2),
	);

	async function loadConfig() {
		if (loading) return;
		loading = true;
		error = null;
		try {
			config = await api.mcpConfig();
		} catch (e) {
			error = e instanceof Error ? e.message : String(e);
		} finally {
			loading = false;
		}
	}

	function openDialog() {
		open = true;
		if (config === null) void loadConfig();
	}

	async function copyText(text: string, target: "url" | "config") {
		await navigator.clipboard?.writeText(text).catch(() => {});
		if (target === "url") {
			copiedUrl = true;
			setTimeout(() => (copiedUrl = false), 1500);
		} else {
			copiedConfig = true;
			setTimeout(() => (copiedConfig = false), 1500);
		}
	}
</script>

<button
	type="button"
	onclick={openDialog}
	title="Connect an MCP client to this sandbox"
	class="inline-flex items-center gap-gutter-xs px-gutter-md py-gutter-xs rounded border border-outline-variant bg-surface-container text-on-surface-variant font-label text-label-lg hover:border-primary hover:text-on-surface transition-colors duration-state-change ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
>
	<Icon name="tune" size={18} />
	Connect MCP
</button>

<Dialog bind:open>
	<DialogBackdrop class="fixed inset-0 z-40 bg-inverse-surface/40" />
	<DialogContent class="fixed left-1/2 top-1/2 z-50 -translate-x-1/2 -translate-y-1/2 m-0 w-[min(36rem,calc(100vw-2rem))] max-h-[calc(100vh-2rem)] overflow-y-auto p-gutter-lg rounded-md bg-surface-container border border-outline-variant shadow-lg flex flex-col gap-gutter-md">
		<div class="flex items-start justify-between gap-gutter-md">
			<div class="flex flex-col gap-gutter-xs">
				<DialogTitle class="font-title text-title-sm text-on-surface">Connect MCP server</DialogTitle>
				<DialogDescription class="font-body text-body-md text-on-surface-variant">
					Expose this isolated visitor sandbox over Streamable HTTP MCP{config ? ` (${config.protocolVersion})` : ""}.
				</DialogDescription>
			</div>
			<DialogClose aria-label="Close" class="shrink-0 inline-flex items-center justify-center rounded text-on-surface-variant hover:text-on-surface hover:bg-surface-container-high focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
				<Icon name="close" size={18} />
			</DialogClose>
		</div>

		{#if loading}
			<p class="font-mono text-mono-sm text-on-surface-variant">Loading sandbox MCP endpoint…</p>
		{:else if error !== null}
			<div class="p-gutter-md rounded bg-error-container text-on-error-container flex items-center justify-between gap-gutter-md">
				<span class="font-mono text-mono-sm">{error}</span>
				<button type="button" onclick={loadConfig} class="px-gutter-sm py-gutter-xs rounded border border-outline-variant bg-surface-container text-on-surface font-label text-label-sm">Retry</button>
			</div>
		{:else if config !== null}
			<div class="flex flex-col gap-gutter-xs">
				<div class="flex items-center justify-between gap-gutter-sm">
					<span class="font-label text-label-sm text-on-surface-variant">Sandbox MCP endpoint URL</span>
					<button
						type="button"
						onclick={() => { if (config) void copyText(config.url, "url"); }}
						class="inline-flex items-center gap-gutter-xs px-gutter-sm py-gutter-xs rounded border border-outline-variant bg-surface-container-low text-on-surface-variant font-label text-label-sm hover:border-primary hover:text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
					>
						<Icon name={copiedUrl ? "check" : "content_copy"} size={16} />
						{copiedUrl ? "Copied" : "Copy URL"}
					</button>
				</div>
				<pre class="p-gutter-sm rounded bg-surface-container-low border border-outline-variant font-mono text-mono-sm text-on-surface overflow-x-auto select-all">{config.url}</pre>
			</div>

			<div class="flex flex-col gap-gutter-xs">
				<div class="flex items-center justify-between gap-gutter-sm">
					<span class="font-label text-label-sm text-on-surface-variant">Client JSON config</span>
					<button
						type="button"
						onclick={() => { void copyText(snippet, "config"); }}
						class="inline-flex items-center gap-gutter-xs px-gutter-sm py-gutter-xs rounded border border-outline-variant bg-surface-container-low text-on-surface-variant font-label text-label-sm hover:border-primary hover:text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
					>
						<Icon name={copiedConfig ? "check" : "content_copy"} size={16} />
						{copiedConfig ? "Copied" : "Copy config"}
					</button>
				</div>
				<pre class="p-gutter-sm rounded bg-surface-container-low border border-outline-variant font-mono text-mono-sm text-on-surface overflow-x-auto select-all">{snippet}</pre>
			</div>

			<div class="flex flex-col gap-gutter-xs">
				<span class="font-label text-label-sm text-on-surface-variant">Available tools ({config.tools.length})</span>
				<ul class="flex flex-col gap-gutter-xs">
					{#each config.tools as tool (tool.name)}
						<li class="p-gutter-sm rounded bg-surface-container-low border border-outline-variant flex flex-col gap-0.5">
							<span class="font-mono text-mono-sm text-on-surface">{tool.name}</span>
							<span class="font-body text-body-sm text-on-surface-variant">{tool.description}</span>
						</li>
					{/each}
				</ul>
			</div>

			<p class="font-body text-body-sm text-on-surface-variant">
				Note: <code class="font-mono text-mono-sm">approve_run</code> requires <code class="font-mono text-mono-sm">confirm: true</code> and records <code class="font-mono text-mono-sm">mcp:&lt;client&gt;</code> in the audit trail.
			</p>
		{/if}
	</DialogContent>
</Dialog>
