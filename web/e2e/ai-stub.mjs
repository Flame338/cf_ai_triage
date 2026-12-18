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

export default class AiStub extends WorkerEntrypoint {
	async fetch() {
		return new Response("Workers AI stub for the console e2e tests", { status: 404 });
	}

	async run(_model, inputs) {
		const text = (inputs?.messages ?? []).map((m) => m.content).join("\n");
		const cited = text.match(/\[((?:rb|pm)-[\w-]+)\]/)?.[1];
		if (inputs?.response_format !== undefined) {
			const failure = Object.keys(ACTION_FOR).find((f) => text.includes(`"failureType":"${f}"`));
			if (failure === undefined) return { response: "{}" };
			return {
				response: {
					actionId: ACTION_FOR[failure],
					confidence: 0.9,
					summary: `Stub diagnosis for ${failure}.`,
					rootCause: `${failure} seen in the telemetry.`,
					rationale: `The e2e stub maps ${failure} to ${ACTION_FOR[failure]}${cited ? ` [${cited}]` : ""}.`,
				},
			};
		}
		return { response: `Stub reply from the e2e model${cited ? ` [${cited}]` : ""}.` };
	}
}
