import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Two speeds: `unit` runs the pure core on Node in well under a second; `workers` boots workerd for
// the Durable Object, the Workflow and the HTTP routes. scripts/check-architecture.mjs keeps unit tests off the runtime.
export default defineConfig({
	test: {
		projects: [
			{
				test: {
					name: "unit",
					include: ["test/unit/**/*.test.ts"],
					environment: "node",
				},
			},
			{
				plugins: [
					cloudflareTest({
						remoteBindings: false,
						wrangler: { configPath: "./wrangler.jsonc" },
					}),
				],
				test: {
					name: "workers",
					include: ["test/workers/**/*.test.ts"],
				},
			},
		],
	},
});
