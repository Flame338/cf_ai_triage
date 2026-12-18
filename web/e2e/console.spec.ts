import { expect, test, type Page } from "@playwright/test";

test.describe.configure({ mode: "serial" });

let page: Page;
const problems: string[] = [];

test.beforeAll(async ({ browser }) => {
	page = await browser.newPage();
	page.on("pageerror", (error) => problems.push(`page error: ${error.message}`));
	page.on("console", (msg) => {
		if (msg.type() === "error") problems.push(`console error: ${msg.text()}`);
	});
	page.on("response", (response) => {
		if (response.status() >= 500) problems.push(`${response.status()} ${response.request().method()} ${response.url()}`);
	});
	page.on("requestfailed", (request) => {
		const aborted = request.failure()?.errorText === "net::ERR_ABORTED";
		if (!aborted && !request.url().includes("/api/ws")) problems.push(`failed ${request.method()} ${request.url()}: ${request.failure()?.errorText}`);
	});
});

test.afterEach(() => {
	const seen = problems.splice(0);
	expect(seen, "browser errors, failed requests and 5xx responses").toEqual([]);
});

test.afterAll(async () => {
	await page.close();
});

const logs = () => page.getByRole("log", { name: "Incident log lines" });

async function openIncident() {
	await page.goto("/");
	await expect(page).toHaveTitle("Incident · Triage");
	await expect(page.getByText("HEALTHY").or(page.getByText("DEGRADED")).first()).toBeVisible();
}

async function breakAndRemediate() {
	await page.getByRole("radio", { name: "Real app" }).click();
	await page.getByRole("button", { name: "Break the real app" }).click();
	await expect(page.getByText("DEGRADED").first()).toBeVisible();
	await expect(logs()).toContainText("TypeError: config.discount.toFixed is not a function (config v2)");
	await page.getByRole("button", { name: "Remediate" }).click();
}

test("every view loads with its heading and title", async () => {
	for (const [path, title, heading] of [
		["/", "Incident · Triage", "Incident"],
		["/kedb", "KEDB · Triage", "Known Error Database"],
		["/search", "Search · Triage", "Search runbooks, postmortems and logs"],
		["/chat", "Chat · Triage", "Workers AI Triage Assistant"],
	] as const) {
		await page.goto(path);
		await expect(page).toHaveTitle(title);
		await expect(page.getByRole("heading", { level: 1, name: heading })).toBeAttached();
	}
	await page.goto("/no-such-page");
	await expect(page.getByRole("heading", { level: 1, name: "Page not found" })).toBeVisible();
});

test("a real-app break is diagnosed, rolled back, verified and saved as a known error", async () => {
	await openIncident();
	await breakAndRemediate();
	await expect(page.getByText("LuxCore + Llama slow path")).toBeVisible();
	await expect(page.getByText(/Fix verified/)).toBeVisible({ timeout: 30_000 });
	await expect(page.getByText("rollback_config").first()).toBeVisible();
	await expect(page.getByText("HEALTHY").first()).toBeVisible();

	await page.getByRole("link", { name: /KEDB/ }).first().click();
	await expect(page).toHaveTitle("KEDB · Triage");
	await expect(page.getByText("all (1)")).toBeVisible();
	await expect(page.getByText("No known errors yet")).toHaveCount(0);
});

test("the same break again takes the KEDB fast path", async () => {
	await openIncident();
	await breakAndRemediate();
	await expect(page.getByText("KEDB fast path")).toBeVisible();
	await expect(page.getByText(/Fix verified/)).toBeVisible({ timeout: 30_000 });
});

test("with the kill switch on, the run waits at Approve until a human approves", async () => {
	await openIncident();
	await page.getByRole("radio", { name: "ON" }).click();
	await breakAndRemediate();
	const approver = page.getByRole("textbox", { name: "Approver name" });
	await expect(approver).toBeVisible({ timeout: 30_000 });
	await approver.fill("e2e");
	await page.getByRole("button", { name: "Approve" }).click();
	await expect(page.getByText(/Fix verified/)).toBeVisible({ timeout: 30_000 });
	await page.getByRole("radio", { name: "OFF" }).click();
});

test("reset returns the sandbox to HEALTHY and empties the live log", async () => {
	await openIncident();
	await page.getByRole("button", { name: "Reset Sandbox" }).first().click();
	await expect(page.getByText("HEALTHY").first()).toBeVisible();
	await expect(logs()).not.toContainText("TypeError");
});

test("poisoning the real cache triggers approval organically with the kill switch off, heals, and enters KEDB", async () => {
	await openIncident();
	await page.getByRole("radio", { name: "Real cache" }).click();
	await page.getByRole("button", { name: "Poison real cache" }).click();
	await expect(page.getByText("DEGRADED").first()).toBeVisible();
	await expect(logs()).toContainText("SyntaxError: corrupt price_cache entry for sku-");
	await page.getByRole("button", { name: "Remediate" }).click();

	const approver = page.getByRole("textbox", { name: "Approver name" });
	await expect(approver).toBeVisible({ timeout: 30_000 });
	await expect(page.getByText("purge_price_cache").first()).toBeVisible();
	await approver.fill("e2e");
	await page.getByRole("button", { name: "Approve" }).click();
	await expect(page.getByText(/Fix verified/)).toBeVisible({ timeout: 30_000 });
	await expect(page.getByText("HEALTHY").first()).toBeVisible();

	await page.getByRole("link", { name: /KEDB/ }).first().click();
	await expect(page).toHaveTitle("KEDB · Triage");
	await expect(page.getByText("all (2)")).toBeVisible();
});

test("breaking the real upstream Worker cascades 502s, recovers via circuit breaker fallback, and enters KEDB", async () => {
	await openIncident();
	await page.getByRole("radio", { name: "Real upstream" }).click();
	await page.getByRole("button", { name: "Break upstream" }).click();
	await expect(page.getByText("DEGRADED").first()).toBeVisible();
	await expect(logs()).toContainText("UpstreamError: upstream discounts returned 503");
	await page.getByRole("button", { name: "Remediate" }).click();

	await expect(page.getByText("LuxCore + Llama slow path")).toBeVisible();
	await expect(page.getByText(/Fix verified/)).toBeVisible({ timeout: 30_000 });
	await expect(page.getByText("enable_discounts_circuit_breaker").first()).toBeVisible();
	await expect(page.getByText("HEALTHY").first()).toBeVisible();
	await expect(page.getByText("· fallback").first()).toBeVisible();

	await page.getByRole("link", { name: /KEDB/ }).first().click();
	await expect(page).toHaveTitle("KEDB · Triage");
	await expect(page.getByText("all (3)")).toBeVisible();
});

test("injecting the silent pricing bug returns 200 OK with bad totals, fails invariants, heals via rollback_config, and enters KEDB", async () => {
	await openIncident();
	await page.getByRole("radio", { name: "Real silent" }).click();
	await page.getByRole("button", { name: "Inject silent bug" }).click();
	await expect(page.getByText("DEGRADED").first()).toBeVisible();
	await expect(logs()).toContainText("InvariantError: HTTP 200 payload violated pricing invariants");
	await expect(page.getByText("· invariant failed").first()).toBeVisible();
	await page.getByRole("button", { name: "Remediate" }).click();

	await expect(page.getByText("LuxCore + Llama slow path")).toBeVisible();
	await expect(page.getByText(/Fix verified/)).toBeVisible({ timeout: 30_000 });
	await expect(page.getByText("rollback_config").first()).toBeVisible();
	await expect(page.getByText("HEALTHY").first()).toBeVisible();

	await page.getByRole("link", { name: /KEDB/ }).first().click();
	await expect(page).toHaveTitle("KEDB · Triage");
	await expect(page.getByText("all (4)")).toBeVisible();
});

test("with live traffic and auto-triage on, a break burns the error budget and heals with no Remediate click", async () => {
	await openIncident();
	const traffic = page.getByRole("switch", { name: "Live traffic" });
	const autoTriage = page.getByRole("switch", { name: "Auto-triage" });
	const lastStatus = page.getByLabel("Last request status");
	await autoTriage.click();
	await expect(autoTriage).toHaveAttribute("aria-checked", "true");
	await traffic.click();
	await expect(lastStatus).toHaveText("HTTP 200");
	// The previous test's break may still sit in the 15 s window: the alert is right to burn until it ages out.
	await expect(page.getByText("Within SLO")).toBeVisible({ timeout: 30_000 });

	await page.getByRole("radio", { name: "Real app" }).click();
	await page.getByRole("button", { name: "Break the real app" }).click();
	await expect(page.getByText("DEGRADED").first()).toBeVisible();
	await expect(lastStatus).toHaveText("HTTP 500");
	await expect(page.getByText("Burning error budget")).toBeVisible();
	await expect(page.getByText(/auto-triage started run/)).toBeVisible();

	await expect(page.getByText("HEALTHY").first()).toBeVisible({ timeout: 30_000 });
	await expect(lastStatus).toHaveText("HTTP 200");
	await expect(page.getByText("Within SLO")).toBeVisible({ timeout: 30_000 });

	await traffic.click();
	await autoTriage.click();
	await expect(autoTriage).toHaveAttribute("aria-checked", "false");
});

test("search finds the bad-config runbook", async () => {
	await page.goto("/search");
	await page.getByRole("searchbox", { name: "Search runbooks, postmortems and logs" }).fill("config discount toFixed");
	await expect(page.getByText("rb-bad-config-deploy").first()).toBeVisible();
});

test("chat without a streaming model says so and offers a retry", async () => {
	await page.goto("/chat");
	await page.getByPlaceholder(/Ask about the incident/).fill("What happened to the checkout API?");
	await page.getByRole("button", { name: "Send" }).click();
	await expect(page.getByText(/the assistant is unavailable/i)).toBeVisible();
	await expect(page.getByRole("button", { name: "Retry" })).toBeVisible();
	await expect(page.getByRole("log", { name: "Conversation" }).getByText("Workers AI · drafting")).toHaveCount(0);
});
