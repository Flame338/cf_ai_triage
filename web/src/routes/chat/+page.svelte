<script lang="ts">
	import Icon from "#lib/components/Icon.svelte";
	import { Chat } from "@ai-sdk/svelte";
	import { DefaultChatTransport } from "ai";
	import { onMount, tick } from "svelte";
	import { live } from "#lib/live.svelte.ts";
	import { chatErrorText } from "#lib/api.ts";
	import AssistantMessage from "#lib/chat/AssistantMessage.svelte";
	import ConfirmCard, { type Card } from "#lib/chat/ConfirmCard.svelte";
	import ContextPanel from "#lib/chat/ContextPanel.svelte";
	import DocumentDrawer from "#lib/components/DocumentDrawer.svelte";
	import { fromEntries, groundingOf, messageText, type ChatMessage } from "#lib/chat/grounding.ts";
	import { shortId } from "#lib/incident/util.ts";
	import { isChatCommand, type FailureType } from "#lib/types.ts";

	const CHAT_MODEL = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
	const APPROVER_KEY = "approver";
	const FIX_TOPIC: Record<FailureType, string> = {
		db_pool_exhaustion: "DB pool exhaustion",
		upstream_502_cascade: "a 502 cascade",
		oom_memory_leak: "an OOM memory leak",
		bad_config_deploy: "a bad config deploy",
		corrupted_price_cache: "a corrupted price cache",
		upstream_discounts_outage: "an upstream discounts outage",
	};

	const chat = new Chat<ChatMessage>({
		transport: new DefaultChatTransport<ChatMessage>({ api: "/api/chat/stream" }),
		messages: fromEntries(live.chat),
	});

	let input = $state("");
	let approver = $state("");
	let nameError = $state(false);
	let contextOpen = $state(false);
	let card = $state<Card | null>(null);
	let dismissedEntry = $state<number | null>(null);
	let log = $state<HTMLDivElement>();
	let messageInput = $state<HTMLInputElement>();
	let pinned = true;

	onMount(() => {
		approver = localStorage.getItem(APPROVER_KEY) ?? "";
	});

	const busy = $derived(chat.status === "submitted" || chat.status === "streaming");
	const idle = $derived(!busy);
	const last = $derived(chat.messages.at(-1));
	const lastGrounding = $derived(last?.role === "assistant" ? groundingOf(last) : null);
	const waiting = $derived(live.waitingRun);
	// Buttons show a short run id and send the full one: a deployed id is 67 characters with nowhere to wrap.
	const prompts = $derived(
		[
			"What's wrong right now?",
			`How do I fix ${FIX_TOPIC[(live.health?.status !== "HEALTHY" ? live.health?.failureType : null) ?? "bad_config_deploy"]}?`,
			"Did the fix work?",
			...(waiting ? [`approve ${waiting.id}`, `reject ${waiting.id}`] : []),
		].map((text) => ({ text, label: shortId(text) })),
	);

	function abandoned(message: ChatMessage, index: number): boolean {
		const streaming = busy && index === chat.messages.length - 1;
		return !streaming && !answersCommand(index) && groundingOf(message) === null && messageText(message).trim() === "";
	}

	function answersCommand(index: number): boolean {
		const asked = chat.messages[index - 1];
		return asked?.role === "user" && isChatCommand(messageText(asked).trim());
	}

	function send(text: string) {
		const message = text.trim();
		if (!message || busy) return;
		const by = approver.trim();
		if (by) localStorage.setItem(APPROVER_KEY, by);
		void chat.sendMessage({ text: message }, { body: { approver: by || undefined } });
	}

	function submit(event: SubmitEvent) {
		event.preventDefault();
		send(input);
		input = "";
	}

	function confirm() {
		if (!card || card.state !== "open") return;
		const by = approver.trim();
		if (!by) {
			nameError = true;
			return;
		}
		nameError = false;
		card.state = "sending";
		card.note = "";
		send("confirm");
		void live.refreshRun(card.runId);
	}

	function closeCard() {
		if (!card || card.state === "sending") return;
		dropCard();
	}

	/** Removes the card; focus inside it moves to the message box instead of being lost with it. */
	function dropCard() {
		if (!card) return;
		const hadFocus = document.activeElement?.closest("[role=alertdialog]") != null;
		dismissedEntry = card.entryId;
		card = null;
		nameError = false;
		if (hadFocus) messageInput?.focus();
	}

	let knownEntries = 0;
	$effect(() => {
		live.chatVersion;
		const count = live.chat.length;
		if (!idle) return;
		if (count === 0 && knownEntries > 0) {
			chat.messages = [];
			chat.clearError();
			card = null;
			dismissedEntry = null;
		} else if (chat.messages.length === 0 && count > 0) {
			chat.messages = fromEntries(live.chat);
		}
		knownEntries = count;
	});

	$effect(() => {
		const run = card ? (live.runs.find((r) => r.id === card!.runId) ?? null) : null;
		if (card?.state === "sending") {
			if (!idle) return;
			if (last?.role === "assistant" && lastGrounding && lastGrounding.entryId === card.entryId) return;
			if (lastGrounding?.sent) {
				// The transcript's reply already records what was sent, so the card has nothing left to say.
				dropCard();
			} else {
				card.state = "failed";
				card.note = lastGrounding?.reply ?? (chat.error ? chatErrorText(chat.error) : "It was not sent.");
			}
			return;
		}
		if (card?.state === "open") {
			// A later message cancelled it, or the run was answered elsewhere: either way nothing is left to confirm.
			if ((idle && lastGrounding?.entryId !== card.entryId) || !run?.awaitingApproval) dropCard();
			return;
		}
		const held = lastGrounding?.held;
		if (!idle || !held || !lastGrounding || card?.entryId === lastGrounding.entryId || dismissedEntry === lastGrounding.entryId) return;
		if (!live.runs.find((r) => r.id === held.runId)?.awaitingApproval) return;
		card = { entryId: lastGrounding.entryId, runId: held.runId, approved: held.approved, state: "open", note: "" };
	});

	const cardRun = $derived(card ? (live.runs.find((r) => r.id === card!.runId) ?? null) : null);

	function onscroll() {
		if (log) pinned = log.scrollHeight - log.scrollTop - log.clientHeight < 40;
	}

	$effect(() => {
		chat.messages.length;
		last && messageText(last);
		chat.status;
		card?.state;
		if (!pinned) return;
		void tick().then(() => log?.scrollTo({ top: log.scrollHeight }));
	});

	const promptClass = "w-full p-gutter-md rounded bg-surface-container-low border border-outline-variant hover:border-primary focus-visible:ring-2 focus-visible:ring-primary focus-visible:outline-none text-left font-body text-body-md text-on-surface transition-colors duration-state-change ease-out disabled:opacity-60";

	let openDoc = $state<string | null>(null);
</script>

<svelte:head><title>Chat · Triage</title></svelte:head>

<div class="grid grid-cols-1 md:grid-cols-12 gap-gutter-lg md:gap-gutter-xl items-start">
	<aside class="md:col-span-4 flex flex-col gap-gutter-lg">
		<button
			type="button"
			class="md:hidden flex items-center justify-between w-full px-gutter-lg py-gutter-md rounded-md bg-surface-container border border-outline-variant font-label text-label-lg text-on-surface focus-visible:ring-2 focus-visible:ring-primary focus-visible:outline-none"
			aria-expanded={contextOpen}
			aria-controls="chat-context"
			onclick={() => (contextOpen = !contextOpen)}
		>
			<span>Grounded context</span>
			<Icon name={contextOpen ? "expand_less" : "expand_more"} />
		</button>
		<div id="chat-context" class={[contextOpen ? "block" : "hidden", "md:block"]}>
			<ContextPanel />
		</div>
		<section aria-label="Suggested prompts" class="hidden md:flex p-gutter-lg rounded-md bg-surface-container border border-outline-variant flex-col gap-gutter-sm">
			<h2 class="font-label text-label-lg text-on-surface">Suggested prompts</h2>
			{#each prompts as { text, label } (text)}
				<button type="button" class={promptClass} title={text} disabled={busy} onclick={() => send(text)}>{label}</button>
			{/each}
		</section>
	</aside>

	<section aria-label="Triage assistant" class="md:col-span-8 rounded-md bg-surface-container border border-outline-variant flex flex-col overflow-hidden">
		<header class="px-gutter-xl py-gutter-md bg-surface-container-low border-b border-outline-variant flex flex-wrap items-center justify-between gap-gutter-sm">
			<div class="flex flex-wrap items-center gap-gutter-sm">
				<h1 class="font-title text-title-sm text-on-surface">Workers AI Triage Assistant</h1>
				<span class="font-mono text-mono-sm text-on-surface-variant break-all">{CHAT_MODEL}</span>
			</div>
			<a href="/kedb" class="font-label text-label-sm text-on-surface-variant hover:text-on-surface underline transition-colors duration-state-change ease-out">View KEDB</a>
		</header>

		<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
		<div bind:this={log} {onscroll} role="log" aria-live="polite" aria-label="Conversation" tabindex="0" class="p-gutter-md md:p-gutter-xl flex flex-col gap-gutter-lg max-h-[60vh] min-h-48 overflow-y-auto wrap-anywhere focus-visible:ring-2 focus-visible:ring-primary focus-visible:outline-none">
			{#if chat.messages.length === 0}
				<p class="font-body text-body-md text-on-surface-variant">No messages yet. Ask what is wrong, or what to do about it.</p>
			{/if}
			{#each chat.messages as message, index (message.id)}
				{#if message.role === "user"}
					<div class="p-gutter-md md:p-gutter-lg rounded bg-surface-container-low border border-outline-variant flex flex-col gap-gutter-xs self-end max-w-xl">
						<span class="font-label text-label-sm text-on-surface-variant">You</span>
						<p class="font-body text-body-md text-on-surface whitespace-pre-wrap">{messageText(message)}</p>
					</div>
				{:else if !abandoned(message, index)}
					<AssistantMessage {message} command={answersCommand(index)} streaming={busy && index === chat.messages.length - 1} onopen={(id) => (openDoc = id)} />
				{/if}
			{/each}
			{#if chat.status === "submitted" || (chat.status === "streaming" && last?.role === "user")}
				<p class="font-label text-label-sm text-on-surface-variant animate-smooth-reveal">Triage is working on it…</p>
			{/if}
		</div>

		{#if card}
			<div class="px-gutter-md md:px-gutter-xl pb-gutter-md">
				<ConfirmCard {card} run={cardRun} bind:approver {nameError} onconfirm={confirm} oncancel={closeCard} />
			</div>
		{/if}

		{#if chat.error}
			<div role="alert" class="mx-gutter-md md:mx-gutter-xl mb-gutter-md px-gutter-md py-gutter-sm rounded border border-error flex flex-wrap items-center justify-between gap-gutter-sm">
				<p class="font-body text-body-md text-error">{chatErrorText(chat.error)}</p>
				<button type="button" onclick={() => void chat.regenerate({ body: { approver: approver.trim() || undefined } })} disabled={busy} class="px-gutter-md py-gutter-xs rounded border border-outline-variant font-label text-label-lg text-on-surface hover:border-primary focus-visible:ring-2 focus-visible:ring-primary focus-visible:outline-none">Retry</button>
			</div>
		{/if}

		<div class="md:hidden px-gutter-md pb-gutter-sm flex gap-gutter-sm overflow-x-auto" role="group" aria-label="Suggested prompts">
			{#each prompts as { text, label } (text)}
				<button type="button" title={text} disabled={busy} onclick={() => send(text)} class="shrink-0 px-gutter-md py-gutter-xs rounded-full bg-surface-container-low border border-outline-variant font-label text-label-sm text-on-surface focus-visible:ring-2 focus-visible:ring-primary focus-visible:outline-none disabled:opacity-60">{label}</button>
			{/each}
		</div>

		<form onsubmit={submit} class="p-gutter-md md:p-gutter-lg bg-surface-container-low border-t border-outline-variant flex flex-col gap-gutter-sm">
			<div class="flex items-center gap-gutter-sm">
				<input
					bind:this={messageInput}
					bind:value={input}
					type="text"
					autocomplete="off"
					placeholder="Ask about the incident, runbooks, or a run waiting for approval…"
					aria-label="Message Triage"
					class="flex-1 min-w-0 px-gutter-md py-gutter-sm rounded bg-surface-container text-on-surface placeholder:text-outline border border-outline-variant font-body text-body-md focus:outline-none focus:border-primary focus-visible:ring-2 focus-visible:ring-primary transition-colors duration-state-change ease-out"
				/>
				{#if busy}
					<button type="button" onclick={() => void chat.stop()} class="px-gutter-lg py-gutter-sm rounded border border-outline-variant text-on-surface font-label text-label-lg hover:border-primary focus-visible:ring-2 focus-visible:ring-primary focus-visible:outline-none shrink-0">Stop</button>
				{/if}
				<button type="submit" disabled={busy || !input.trim()} class="px-gutter-lg py-gutter-sm rounded bg-primary text-on-primary font-label text-label-lg hover:bg-primary-container active:translate-y-px transition-colors duration-state-change ease-out focus-visible:ring-2 focus-visible:ring-primary focus-visible:outline-none disabled:opacity-60 shrink-0">Send</button>
			</div>
		</form>
	</section>
</div>

<DocumentDrawer id={openDoc} onclose={() => (openDoc = null)} />
