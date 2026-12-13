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
