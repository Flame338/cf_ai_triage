<script lang="ts">
	import Icon from "#lib/components/Icon.svelte";
	import { api } from "#lib/api.ts";
	import { live } from "#lib/live.svelte.ts";
	import { TRAFFIC_INTERVAL_MS, TRAFFIC_MAX_MS, type Probe, type SloStatus } from "#lib/types.ts";
	import { clockMs, shortId } from "./util.ts";

	const STRIP = 40;

	let on = $state(false);
	let probes = $state<Probe[]>([]);
	let slo = $state<SloStatus | null>(null);
	let error = $state<string | null>(null);
	let stopsAtMs = $state(0);
	let note = $state<string | null>(null);
	let inFlight = false;

	async function tick() {
		if (inFlight || document.hidden) return;
		if (Date.now() >= stopsAtMs) {
			on = false;
			note = `Traffic stopped after ${TRAFFIC_MAX_MS / 60_000} minutes; turn it on again to keep watching.`;
			return;
		}
		inFlight = true;
		try {
			const result = await api.traffic();
			probes = [...probes, result.probe].slice(-STRIP);
			slo = result.slo;
			error = null;
			if (result.autoTriage.started) note = `Burn rate crossed ${result.slo.threshold}×: auto-triage started run ${shortId(result.autoTriage.runId)}`;
		} catch (e) {
			error = e instanceof Error ? e.message : String(e);
		} finally {
			inFlight = false;
		}
	}

	$effect(() => {
		if (!on) return;
		stopsAtMs = Date.now() + TRAFFIC_MAX_MS;
		note = null;
		void tick();
		const timer = setInterval(() => void tick(), TRAFFIC_INTERVAL_MS);
		return () => clearInterval(timer);
	});

	const LABEL: Record<Probe["verdict"], string> = { good: "200 OK", error: "5xx", bad_payload: "200, bad payload", rate_limited: "rate limited", other: "not counted" };
	const cell = (p: Probe) =>
		p.verdict === "good" ? "bg-tertiary" : p.verdict === "error" ? "bg-error" : p.verdict === "bad_payload" ? "bg-error/50 ring-1 ring-inset ring-error" : "bg-outline-variant";
	const burn = (rate: number) => `${rate.toFixed(1)}×`;
	const latest = $derived(probes.at(-1) ?? null);

	const switchClass = (checked: boolean) => [
		"inline-flex items-center gap-gutter-xs px-gutter-md py-gutter-xs rounded font-label text-label-lg border transition-colors duration-state-change ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:cursor-wait",
		checked ? "bg-primary text-on-primary border-primary" : "bg-surface-container-low text-on-surface-variant border-outline-variant hover:border-primary",
	];
</script>

<section aria-label="Live traffic and SLO" class="p-gutter-md rounded-md bg-surface-container border border-outline-variant flex flex-col gap-gutter-sm">
	<div class="flex flex-col md:flex-row md:items-center gap-gutter-sm">
		<div class="flex flex-col gap-gutter-xs">
			<h2 class="font-title text-title-sm text-on-surface">Live traffic and SLO</h2>
			<p class="font-body text-body-md text-on-surface-variant text-pretty">
				Sends a real request to your checkout API's public URL every {TRAFFIC_INTERVAL_MS / 1000} s. The SLO is 99% good requests, where good means no 5xx and a quote that passes every pricing invariant. With auto-triage on, a firing burn-rate alert starts a run without anyone pressing Remediate.
			</p>
		</div>
		<div class="flex items-center gap-gutter-xs md:ml-auto shrink-0">
			<button type="button" role="switch" aria-checked={on} aria-label="Live traffic" onclick={() => (on = !on)} class={switchClass(on)}>
				<Icon name={on ? "block" : "play_arrow"} size={18} />
				Traffic {on ? "on" : "off"}
			</button>
			<button
				type="button"
				role="switch"
				aria-checked={live.autoTriage.enabled}
				aria-label="Auto-triage"
				disabled={live.busy}
				onclick={() => void live.setAutoTriage(!live.autoTriage.enabled)}
				class={switchClass(live.autoTriage.enabled)}
			>
				<Icon name="bolt" size={18} />
				Auto-triage {live.autoTriage.enabled ? "on" : "off"}
			</button>
		</div>
	</div>

	<div class="flex flex-wrap items-center gap-x-gutter-md gap-y-gutter-xs font-mono text-mono-sm">
		{#if slo}
			<span
				role="status"
				aria-label="SLO alert"
				class={["px-gutter-xs rounded-sm font-label text-label-sm", slo.firing ? "bg-error text-on-error" : slo.long.events === 0 ? "bg-surface-container-high text-on-surface-variant" : "bg-tertiary-container text-on-tertiary-container"]}
			>
				{slo.firing ? "Burning error budget" : slo.long.events === 0 ? "No data" : "Within SLO"}
			</span>
			<span class="text-on-surface-variant">burn <span class="text-on-surface tabular-nums" aria-label="Short window burn rate">{burn(slo.short.burnRate)}</span> over {slo.short.windowMs / 1000} s ({slo.short.bad}/{slo.short.events} bad)</span>
			<span class="text-on-surface-variant">burn <span class="text-on-surface tabular-nums">{burn(slo.long.burnRate)}</span> over {slo.long.windowMs / 1000} s ({slo.long.bad}/{slo.long.events} bad)</span>
			<span class="text-on-surface-variant">pages at {slo.threshold}× in both</span>
		{:else}
			<span class="text-on-surface-variant">No traffic yet.</span>
		{/if}
	</div>

	{#if probes.length > 0}
		<ol aria-label="Live requests" class="flex flex-wrap gap-px">
			{#each probes as p (p.atMs)}
				<li class={["size-3 rounded-[2px]", cell(p)]} title="{clockMs(p.atMs)} · HTTP {p.status} · {LABEL[p.verdict]} · {p.latencyMs} ms"><span class="sr-only">HTTP {p.status} {LABEL[p.verdict]}</span></li>
			{/each}
		</ol>
	{/if}
	{#if latest}
		<p class="font-mono text-mono-sm text-on-surface-variant">
			Last: <span aria-label="Last request status" class={latest.verdict === "good" ? "text-tertiary" : "text-error"}>HTTP {latest.status}</span> · {LABEL[latest.verdict]} · {latest.latencyMs} ms{latest.requestId ? ` · request ${shortId(latest.requestId)}` : ""}
		</p>
	{/if}
	<div role="status" aria-live="polite" class="flex flex-col gap-gutter-xs">
		{#if live.autoTriage.lastRun}
			<p class="font-body text-body-md text-on-surface-variant">Auto-triage last started run <span class="font-mono text-mono-sm text-on-surface">{shortId(live.autoTriage.lastRun.runId)}</span> at {clockMs(live.autoTriage.lastRun.atMs)}.</p>
		{/if}
		{#if note}<p class="font-body text-body-md text-on-surface-variant">{note}</p>{/if}
		{#if error}<p class="font-body text-body-md text-error">{error}</p>{/if}
	</div>
</section>
