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
							bindings: { SESSION_SECRET: "test-session-secret", PRIVATE_MODE: "off", ACCESS_TEAM_DOMAIN: "https://triage-test.cloudflareaccess.com", ACCESS_AUD: "a".repeat(64), AI_DAILY_NEURONS: "1000000", TARGET_PUBLIC_ORIGIN: "https://target.test" },
							ratelimits: {
								AI_LIMITER: { namespace_id: "1001", simple: { limit: 10_000, period: 60 } },
								WRITE_LIMITER: { namespace_id: "1002", simple: { limit: 10_000, period: 60 } },
								SANDBOX_LIMITER: { namespace_id: "1003", simple: { limit: 10_000, period: 60 } },
							},
							workers: [
								{
									name: "cf-ai-triage-target",
									modules: true,
									scriptPath: "./target/dist/index.js",
									compatibilityDate: "2026-12-08",
									durableObjects: { TARGET_OBJECTS: { className: "TargetObject", useSQLite: true } },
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
				plugins: [cloudflareTest({ remoteBindings: false, wrangler: { configPath: "./target/wrangler.jsonc" } })],
				test: {
					name: "target",
					include: ["target/test/**/*.test.ts"],
				},
			},
		],
	},
});
