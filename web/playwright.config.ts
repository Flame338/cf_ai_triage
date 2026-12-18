import { defineConfig, devices } from "@playwright/test";

const port = Number(process.env.E2E_PORT ?? 8797);
const ci = process.env.CI !== undefined;

export default defineConfig({
	testDir: "e2e",
	outputDir: "e2e/.results",
	workers: 1,
	forbidOnly: ci,
	timeout: 60_000,
	expect: { timeout: 15_000 },
	reporter: ci ? [["list"], ["html", { open: "never", outputFolder: "e2e/.report" }]] : [["list"]],
	use: {
		baseURL: `http://localhost:${port}`,
		trace: "retain-on-failure",
		screenshot: "only-on-failure",
		launchOptions: { slowMo: process.env.E2E_VIDEO ? 250 : 0 },
	},
	projects: [{ name: "chrome", use: { ...devices["Desktop Chrome"], channel: "chrome" } }],
	webServer: {
		command: "node e2e/serve.mjs",
		url: `http://localhost:${port}`,
		reuseExistingServer: !ci,
		timeout: 240_000,
		env: { E2E_PORT: String(port) },
	},
});
