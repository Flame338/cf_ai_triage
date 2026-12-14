<script lang="ts">
	import { page } from "$app/state";

	const missing = $derived(page.status === 404);
</script>

<svelte:head>
	<title>{missing ? "Not found" : "Error"} · Triage</title>
	<meta name="robots" content="noindex" />
</svelte:head>

<section class="flex flex-col gap-gutter-sm max-w-[80ch]">
	<h1 class="font-headline text-headline-md text-on-surface">{missing ? "Page not found" : "Something went wrong"}</h1>
	<p class="font-body text-body-md text-on-surface-variant text-pretty">
		{missing ? `Triage has no page at ${page.url.pathname}.` : (page.error?.message ?? `Error ${page.status}.`)}
	</p>
	<a href="/" class="self-start font-label text-label-lg text-on-surface underline decoration-outline-variant underline-offset-4 hover:decoration-primary rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">Open the incident view</a>
</section>
