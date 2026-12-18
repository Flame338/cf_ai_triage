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
						miniflare: {
							bindings: { SESSION_SECRET: "test-session-secret", AI_DAILY_NEURONS: "1000000", TARGET_PUBLIC_ORIGIN: "https://target.test" },
							ratelimits: {
								AI_LIMITER: { namespace_id: "1001", simple: { limit: 10_000, period: 60 } },
								WRITE_LIMITER: { namespace_id: "1002", simple: { limit: 10_000, period: 60 } },
								SANDBOX_LIMITER: { namespace_id: "1003", simple: { limit: 10_000, period: 60 } },
								TRAFFIC_LIMITER: { namespace_id: "1004", simple: { limit: 10_000, period: 60 } },
							},
							workers: [
								{
									name: "cf-ai-triage-discounts",
									modules: true,
									scriptPath: "./upstream/dist/index.js",
									compatibilityDate: "2026-12-08",
									durableObjects: { DISCOUNTS_OBJECTS: { className: "DiscountsObject", useSQLite: true } },
								},
								{
									name: "cf-ai-triage-target",
									modules: true,
									scriptPath: "./target/dist/index.js",
									compatibilityDate: "2026-12-08",
									durableObjects: { TARGET_OBJECTS: { className: "TargetObject", useSQLite: true } },
									serviceBindings: { DISCOUNTS: "cf-ai-triage-discounts" },
									ratelimits: { PUBLIC_LIMITER: { namespace_id: "3001", simple: { limit: 10_000, period: 60 } } },
								},
							],
						},
					}),
				],
				test: {
					name: "workers",
					include: ["test/workers/**/*.test.ts"],
					globalSetup: ["./test/build-target.mjs"],
				},
			},
			{
				plugins: [
					cloudflareTest({
						remoteBindings: false,
						wrangler: { configPath: "./target/wrangler.jsonc" },
						miniflare: {
							workers: [
								{
									name: "cf-ai-triage-discounts",
									modules: true,
									scriptPath: "./upstream/dist/index.js",
									compatibilityDate: "2026-12-08",
									durableObjects: { DISCOUNTS_OBJECTS: { className: "DiscountsObject", useSQLite: true } },
								},
							],
						},
					}),
				],
				test: {
					name: "target",
					include: ["target/test/**/*.test.ts"],
					globalSetup: ["./test/build-target.mjs"],
				},
			},
			{
				plugins: [cloudflareTest({ remoteBindings: false, wrangler: { configPath: "./upstream/wrangler.jsonc" } })],
				test: {
					name: "upstream",
					include: ["upstream/test/**/*.test.ts"],
				},
			},
		],
	},
});
