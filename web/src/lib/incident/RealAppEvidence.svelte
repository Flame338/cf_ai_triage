<script lang="ts">
	import { onMount, untrack } from "svelte";
	import Icon from "#lib/components/Icon.svelte";
	import { api } from "#lib/api.ts";
	import { live } from "#lib/live.svelte.ts";
	import { checkPricePayload, TARGET_HEADERS, type TargetRequest } from "#lib/types.ts";
	import { clockMs, shortId } from "./util.ts";

	let requests = $state<TargetRequest[]>([]);
	let phase = $state<"loading" | "ready" | "error">("loading");
	let url = $state<string | null>(null);
	let calling = $state(false);
	let copied = $state(false);
	let error = $state<string | null>(null);
	let last = $state<{
		status: number;
		ms: number;
		requestId: string | null;
		configVersion: string | null;
		workerVersion: string | null;
		pricingMode: string | null;
		body: string;
	} | null>(null);
	let seq = 0;

	async function load() {
		const mine = ++seq;
		try {
			const next = (await api.realAppRequests()).requests;
			if (mine !== seq) return;
			requests = next;
			error = null;
			phase = "ready";
		} catch (e) {
			if (mine !== seq) return;
			error = e instanceof Error ? e.message : String(e);
			if (phase === "loading") phase = "error";
		}
	}

	async function capability(): Promise<string> {
		url ??= (await api.realAppCapability()).url;
		return url;
	}

	async function callIt() {
		calling = true;
		try {
			const target = await capability();
			const started = performance.now();
			const response = await fetch(target, { cache: "no-store" });
			const body = await response.text();
			last = {
				status: response.status,
				ms: Math.round(performance.now() - started),
				requestId: response.headers.get(TARGET_HEADERS.requestId),
				configVersion: response.headers.get(TARGET_HEADERS.configVersion),
				workerVersion: response.headers.get(TARGET_HEADERS.workerVersion),
				pricingMode: response.headers.get(TARGET_HEADERS.pricingMode),
				body,
			};
			error = null;
			await load();
		} catch (e) {
			error = e instanceof Error ? e.message : String(e);
		} finally {
			calling = false;
		}
	}

	async function copyCurl() {
		await navigator.clipboard.writeText(`curl -i '${await capability()}'`);
		copied = true;
		setTimeout(() => (copied = false), 1500);
	}

	onMount(() => {
		void load();
	});

	let lastVersion = untrack(() => live.realAppVersion);
	$effect(() => {
		const version = live.realAppVersion;
		if (version === lastVersion) return;
		lastVersion = version;
		const timer = setTimeout(() => void load(), 250);
		return () => clearTimeout(timer);
	});

	const invariantIssue = (status: number, route: string, body: string | null | undefined): string | null => {
		if (route !== "GET /price" || status < 200 || status >= 300 || body == null) return null;
		const report = checkPricePayload(body);
		return report.ok ? null : report.summary;
	};
	const lastIssue = $derived(last ? invariantIssue(last.status, "GET /price", last.body) : null);
	const tone = (status: number, issue: string | null = null) => (status >= 500 || issue !== null ? "text-error" : status >= 400 ? "text-on-secondary-container" : "text-tertiary");
	const shown = $derived(requests.slice(-20).reverse());
</script>

<section aria-label="Checkout API requests" class="p-gutter-md rounded-md bg-surface-container border border-outline-variant flex flex-col gap-gutter-md">
	<div class="flex flex-col gap-gutter-xs">
		<h2 class="font-title text-title-sm text-on-surface">Real checkout API</h2>
		<p class="font-body text-body-md text-on-surface-variant text-pretty">
			Every request your checkout API Worker served, as it recorded it. Call it yourself: the request goes from your browser straight to the API's own address, not through Triage, and its request id shows up below marked <b class="font-medium text-on-surface">You</b>.
		</p>
	</div>

	<div class="flex flex-wrap items-center gap-gutter-xs">
		<button
			type="button"
			disabled={calling}
			onclick={callIt}
			class="inline-flex items-center gap-gutter-xs px-gutter-md py-gutter-xs rounded bg-primary text-on-primary font-label text-label-lg hover:bg-primary-container transition-colors duration-state-change ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 disabled:opacity-60"
		>
			<Icon name={calling ? "progress_activity" : "send"} size={18} />
			Call it yourself
		</button>
		<button
			type="button"
			onclick={copyCurl}
			class="inline-flex items-center gap-gutter-xs px-gutter-md py-gutter-xs rounded border border-outline-variant bg-surface-container text-on-surface-variant font-label text-label-lg hover:border-primary hover:text-on-surface transition-colors duration-state-change ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
		>
			<Icon name={copied ? "check" : "content_copy"} size={18} />
			{copied ? "Copied" : "Copy curl"}
		</button>
		{#if url}<a href={url} target="_blank" rel="noopener" class="font-mono text-mono-sm text-on-surface-variant underline decoration-outline-variant underline-offset-4 hover:text-on-surface break-all">{url.replace(/^https?:\/\//, "").replace(/\/p\/([0-9a-f]{6})[0-9a-f]+/, "/p/$1…")}</a>{/if}
	</div>

	<div role="status" aria-live="polite">
		{#if last}
			<div class="p-gutter-sm rounded border border-outline-variant bg-surface-container-low font-mono text-mono-sm flex flex-col gap-gutter-xs">
				<span>
					<span class="font-medium {tone(last.status, lastIssue)}">HTTP {last.status}{lastIssue ? " · invariant failed" : ""}</span>
					<span class="text-on-surface-variant">
						in {last.ms} ms · config v{last.configVersion ?? "?"}{last.pricingMode ? ` · ${last.pricingMode}` : ""} · request {last.requestId ? shortId(last.requestId) : "?"}
					</span>
				</span>
				{#if last.workerVersion}<span class="text-on-surface-variant">worker version {shortId(last.workerVersion)}</span>{/if}
				{#if lastIssue}<span class="text-error">{lastIssue}</span>{/if}
				<code class="text-on-surface break-all">{last.body}</code>
			</div>
		{/if}
		{#if error}<p class="font-body text-body-md text-error">{error}</p>{/if}
	</div>

	{#if shown.length > 0}
		<ul class="flex flex-col divide-y divide-outline-variant border-y border-outline-variant">
			{#each shown as r (r.requestId)}
				{@const mine = r.requestId === last?.requestId}
				{@const issue = invariantIssue(r.status, r.route, r.responseBody)}
				<li>
					<details class={["group", mine && "bg-tertiary-container/40"]}>
						<summary class="cursor-pointer list-none py-gutter-xs px-gutter-xs grid grid-cols-[auto_auto_1fr_auto_auto] md:grid-cols-[auto_auto_auto_1fr_auto_auto_auto] items-center gap-x-gutter-sm font-mono text-mono-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded-sm">
							<Icon name="chevron_right" class="text-on-surface-variant transition-transform duration-state-change group-open:rotate-90" size={16} />
							<span class="text-on-surface-variant tabular-nums">{clockMs(r.atMs)}</span>
							<span class="max-md:hidden text-on-surface-variant" title={r.requestId}>{shortId(r.requestId)}</span>
							<span class="text-on-surface truncate">
								{r.route}{r.configVersion !== null ? ` · v${r.configVersion}` : ""}{r.pricingMode === "fallback" ? " · fallback" : ""}{issue ? " · invariant failed" : ""}
							</span>
							<span class="max-md:hidden text-on-surface-variant tabular-nums text-right">{r.latencyMs} ms</span>
							<span class="font-medium tabular-nums {tone(r.status, issue)}">{r.status}</span>
							<span class={["px-gutter-xs rounded-sm font-label text-label-sm", r.source === "public" ? "bg-tertiary-container text-on-tertiary-container" : "bg-surface-container-high text-on-surface-variant"]}>{r.source === "public" ? "You" : "Triage"}</span>
						</summary>
						<div class="px-gutter-xs pb-gutter-sm flex flex-col gap-gutter-xs font-mono text-mono-sm text-on-surface-variant">
							<span>request {r.requestId}</span>
							{#if r.workerVersion}<span>worker version {r.workerVersion}</span>{/if}
							{#if r.pricingMode}<span>pricing mode {r.pricingMode}</span>{/if}
							{#if r.upstreamService}<span>upstream {r.upstreamService} · HTTP {r.upstreamStatus ?? "?"}{r.upstreamLatencyMs != null ? ` · ${r.upstreamLatencyMs} ms` : ""}</span>{/if}
							{#if issue}<span class="text-error">{issue}</span>{/if}
							{#if r.responseBody}<code class="text-on-surface break-all">{r.responseBody}</code>{/if}
							{#if r.error}<span class="text-error">{r.error}</span>{/if}
							{#if r.stack}<pre class="whitespace-pre-wrap break-all text-on-surface">{r.stack}</pre>{/if}
						</div>
					</details>
				</li>
			{/each}
		</ul>
		{#if requests.length > shown.length}<p class="font-label text-label-sm text-on-surface-variant">Showing the newest {shown.length} of {requests.length} recorded in this sandbox.</p>{/if}
	{:else if phase === "loading"}
		<p class="font-body text-body-md text-on-surface-variant">Loading checkout API requests…</p>
	{:else if phase === "ready"}
		<p class="font-body text-body-md text-on-surface-variant">No requests recorded yet. Break the real app or call it yourself.</p>
	{/if}
</section>
