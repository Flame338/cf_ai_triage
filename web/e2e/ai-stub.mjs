import { WorkerEntrypoint } from "cloudflare:workers";

const ACTION_FOR = {
	bad_config_deploy: "rollback_config",
	corrupted_price_cache: "purge_price_cache",
	upstream_discounts_outage: "enable_discounts_circuit_breaker",
	silent_pricing_bug: "rollback_config",
	db_pool_exhaustion: "terminate_idle_transactions",
	upstream_502_cascade: "enable_circuit_breaker",
	oom_memory_leak: "scale_out_lower_concurrency",
};

const KNOWN_ACTION_IDS = [
	"rollback_last_deploy",
	"reduce_worker_concurrency",
	"enable_circuit_breaker",
	"cap_retries",
	"scale_out_lower_concurrency",
	"rollback_config",
	"purge_price_cache",
	"enable_discounts_circuit_breaker",
	"terminate_idle_transactions",
];

export default class AiStub extends WorkerEntrypoint {
	async fetch() {
		return new Response("Workers AI stub for the console e2e tests", { status: 404 });
	}

	async run(_model, inputs) {
		const messages = inputs?.messages ?? [];
		const text = messages.map((m) => m.content).join("\n");
		const userText = messages.filter((m) => m.role !== "system").map((m) => m.content).join("\n");
		const cited = text.match(/\[(rb-custom-[\w-]+)\]/)?.[1] ?? text.match(/\[((?:rb|pm)-[\w-]+)\]/)?.[1];
		if (inputs?.response_format !== undefined) {
			const failure = Object.keys(ACTION_FOR).find((f) => text.includes(`"failureType":"${f}"`));
			const actionId =
				failure !== undefined
					? ACTION_FOR[failure]
					: (KNOWN_ACTION_IDS.find((id) => userText.includes(id)) ?? "terminate_idle_transactions");
			const label = failure ?? "custom_incident";
			return {
				response: {
					actionId,
					confidence: 0.9,
					summary: `Stub diagnosis for ${label}.`,
					rootCause: `${label} seen in the telemetry.`,
					rationale: `The e2e stub maps ${label} to ${actionId}${cited ? ` [${cited}]` : ""}.`,
				},
			};
		}
		return { response: `Stub reply from the e2e model${cited ? ` [${cited}]` : ""}.` };
	}
}
