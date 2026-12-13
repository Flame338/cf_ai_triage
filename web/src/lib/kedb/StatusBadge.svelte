<script lang="ts">
	import type { KnownErrorStatus } from "#lib/types.ts";

	let { status }: { status: KnownErrorStatus } = $props();
</script>

<span
	title={status === "active" ? "Matched on the fast path" : "A fix from this entry failed verification; it is skipped on the fast path"}
	class={["px-gutter-sm py-gutter-xs rounded-sm font-label text-label-sm", status === "active" ? "bg-tertiary-container text-on-tertiary-container" : "bg-secondary-container text-on-secondary-container"]}
>
	{status}
</span>
