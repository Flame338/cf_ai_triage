import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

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
						// Tests share one sandbox per file, so the shared limits and budget would trip mid-file.
						// The limiter and budget tests drive them on purpose; see test/workers/admission.test.ts.
						miniflare: {
							bindings: { SESSION_SECRET: "test-session-secret", AI_DAILY_NEURONS: "1000000" },
							ratelimits: {
								AI_LIMITER: { namespace_id: "1001", simple: { limit: 10_000, period: 60 } },
								WRITE_LIMITER: { namespace_id: "1002", simple: { limit: 10_000, period: 60 } },
								SANDBOX_LIMITER: { namespace_id: "1003", simple: { limit: 10_000, period: 60 } },
							},
						},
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
