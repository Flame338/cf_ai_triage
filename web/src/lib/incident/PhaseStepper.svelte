<script lang="ts">
	import Icon from "#lib/components/Icon.svelte";
	import type { PhaseView, RunPhase, RunView, StageState } from "#lib/types.ts";
	import type { IconName } from "#lib/icons.ts";
	import { PHASE_LABELS } from "./util.ts";

	let { run, now }: { run: RunView | null; now: number } = $props();

	const IDLE: PhaseView[] = (Object.keys(PHASE_LABELS) as RunPhase[]).map((phase) => ({ phase, state: "pending", startMs: null, endMs: null }));
	const ICON: Record<StageState, IconName> = { done: "check_circle", failed: "cancel", active: "progress_activity", pending: "radio_button_unchecked", skipped: "remove" };
	const TONE: Record<StageState, string> = {
		done: "text-tertiary",
		failed: "text-error",
		active: "text-on-surface",
		pending: "text-on-surface-variant opacity-70",
		skipped: "text-on-surface-variant opacity-50",
	};
	const BAR: Record<StageState, string> = {
		done: "bg-tertiary",
		failed: "bg-error",
		active: "bg-primary",
		pending: "bg-outline-variant",
		skipped: "bg-outline-variant",
	};

	const phases = $derived(run?.phases ?? IDLE);

	function note(phase: PhaseView): string {
		if (!run) return "";
		if (phase.phase === "approval" && run.awaitingApproval) return "waiting for you";
		if (phase.phase === "verify" && run.stabilizeEndsAtMs !== null) return `${Math.max(0, Math.ceil((run.stabilizeEndsAtMs - now) / 1000))}s left`;
		if (phase.phase === "diagnosis" && run.path === "kedb" && phase.state !== "pending") return "known error";
		if (phase.phase === "approval" && phase.state === "skipped" && run.stages.some((s) => s.stage === "apply" && s.state !== "skipped")) return "not needed";
		return "";
	}
</script>

<ol aria-label="Run phases" class="grid grid-cols-5 gap-gutter-xs">
	{#each phases as phase, i (phase.phase)}
		{@const waiting = phase.phase === "approval" && run?.awaitingApproval}
		{@const extra = note(phase)}
		<li aria-current={phase.state === "active" ? "step" : undefined} aria-label="{PHASE_LABELS[phase.phase]}: {extra || phase.state}" class="flex flex-col gap-gutter-xs min-w-0">
			<span class={["h-1 rounded-full transition-colors duration-state-change", waiting ? "bg-secondary" : BAR[phase.state]]}></span>
			<span class={["flex max-sm:flex-col max-sm:items-start sm:items-center gap-gutter-xs min-w-0", waiting ? "text-on-secondary-container" : TONE[phase.state]]}>
				<Icon name={waiting ? "front_hand" : ICON[phase.state]} class={["text-[16px] shrink-0", phase.state === "active" && !waiting && "animate-spin"]} />
				<span class="font-mono text-mono-sm truncate"><span class="max-lg:hidden">{i + 1} · </span>{PHASE_LABELS[phase.phase]}</span>
			</span>
			{#if extra}<span class="font-label text-label-sm text-on-surface-variant tabular-nums text-pretty">{extra}</span>{/if}
		</li>
	{/each}
</ol>
