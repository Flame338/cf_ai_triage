import { beforeEach, describe, expect, it } from "vitest";
import { ALLOWED_LATENESS_MS, CONTROL_WINDOW_MS, OBSERVE_WINDOW_MS, RequestBudget } from "../../src/core/cloudflare-api";
import type { ActionId } from "../../src/core/actions";
import type { Effect, Since } from "../../src/core/effects";
import { cloudflareTarget } from "../../src/remediation/cloudflare-target";
import { remediationTarget, targetSpecFor } from "../../src/remediation/target";
import { ACCOUNT, ENV, FakeCloudflare, ok, SCRIPT, TOKEN } from "./fake-cloudflare";
import { SID, sandbox, visit } from "./session";

const BASE = "https://triage.test";
const CONFIG = { accountId: ACCOUNT, apiToken: TOKEN, scriptName: SCRIPT };
const QUERY_URL = `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/workers/observability/telemetry/query`;
const DEPLOYMENTS_URL = `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/workers/scripts/${SCRIPT}/deployments`;
const T = Date.UTC(2026, 11, 14, 12);
const SINCE: Since = { appliedAtMs: T, incidentStartedAtMs: T - 120_000 };
const READY = T + OBSERVE_WINDOW_MS + ALLOWED_LATENESS_MS;

const isQuery = (r: { url: string }) => r.url === QUERY_URL;
const tooMany = (retryAfter: string | null) => () =>
	Response.json({ success: false, errors: [{ message: "Too many requests" }] }, { status: 429, headers: retryAfter === null ? {} : { "Retry-After": retryAfter } });

async function applied(runId: string, actionId: ActionId = "rollback_last_deploy"): Promise<Effect> {
	const post = (path: string) => visit(`${BASE}${path}`, { method: "POST" });
	expect((await post("/api/reset")).status).toBe(200);
	expect((await post("/api/chaos/upstream_502_cascade")).status).toBe(200);
	const result = await sandbox().applyRemediation(runId, actionId, { kind: "human", by: "test" });
	if (result.status !== "applied") throw new Error(`expected ${actionId} to apply`);
	return { runId, actionId, appliedAtMs: result.appliedAtMs };
}

describe("cloudflare target: observe", () => {
	let fake: FakeCloudflare;
	beforeEach(() => {
		fake = new FakeCloudflare(READY);
		fake.log({ from: SINCE.incidentStartedAtMs - CONTROL_WINDOW_MS, spanMs: CONTROL_WINDOW_MS, count: 100, failing: 2 });
	});
	const target = (budget?: RequestBudget) => cloudflareTarget(sandbox(), CONFIG, fake.deps(budget));

	it("queries the account's telemetry with the token, for the window and then the control period", async () => {
		fake.log({ from: T, spanMs: OBSERVE_WINDOW_MS, count: 50, failing: 1 });
		expect(await target().observe(SINCE)).toEqual({ status: "observed", window: { lines: 50, failing: 1 }, control: { lines: 100, failing: 2 } });
		expect(fake.requests.map((r) => [r.method, r.url, r.authorization])).toEqual([
			["POST", QUERY_URL, `Bearer ${TOKEN}`],
			["POST", QUERY_URL, `Bearer ${TOKEN}`],
		]);
		expect(fake.requests.map((r) => r.body)).toMatchObject([
			{ view: "events", limit: 2_000, timeframe: { from: T, to: T + OBSERVE_WINDOW_MS } },
			{ view: "events", limit: 2_000, timeframe: { from: SINCE.incidentStartedAtMs - CONTROL_WINDOW_MS, to: SINCE.incidentStartedAtMs } },
		]);
	});

	it("makes no request while the allowed-lateness window is open", async () => {
		fake.now = READY - 1;
		expect(await target().observe(SINCE)).toEqual({ status: "not_yet", readyAtMs: READY });
		expect(fake.requests).toEqual([]);
	});

	it("counts late-arriving lines once the lateness window has passed", async () => {
		fake.log({ from: T + OBSERVE_WINDOW_MS - 1_000, spanMs: 1_000, count: 10, failing: 10, lateMs: ALLOWED_LATENESS_MS });
		expect(await target().observe(SINCE)).toMatchObject({ status: "observed", window: { lines: 10, failing: 10 } });
	});

	it("pages through windows of more than 2,000 events by the last event id", async () => {
		fake.log({ from: T, spanMs: OBSERVE_WINDOW_MS, count: 4_500, failing: 45 });
		expect(await target().observe(SINCE)).toMatchObject({ status: "observed", window: { lines: 4_500, failing: 45 } });
		const window = fake.requests.filter((r) => (r.body as { timeframe: { from: number } }).timeframe.from === T).map((r) => (r.body as { offset?: string }).offset ?? null);
		expect(window).toEqual([null, expect.any(String), expect.any(String)]);
	});

	it("stops paging at ten pages, so one observe cannot spend the account's request budget", async () => {
		fake.log({ from: T, spanMs: OBSERVE_WINDOW_MS, count: 22_000, failing: 0 });
		expect(await target().observe(SINCE)).toMatchObject({ window: { lines: 20_000 } });
		expect(fake.requests.length).toBe(11);
	});

	it("waits out a short Retry-After and tries again", async () => {
		fake.once(isQuery, tooMany("2"));
		expect(await target().observe(SINCE)).toMatchObject({ status: "observed" });
		expect(fake.slept).toEqual([2_000]);
		expect(fake.requests.length).toBe(3);
	});

	it("answers not_yet until a long Retry-After, so the Workflow sleeps instead of the request", async () => {
		fake.once(isQuery, tooMany("120"));
		expect(await target().observe(SINCE)).toEqual({ status: "not_yet", readyAtMs: READY + 120_000 });
		expect(fake.slept).toEqual([]);
	});

	it("gives up after three rate-limited attempts", async () => {
		for (let i = 0; i < 3; i++) fake.once(isQuery, tooMany("1"));
		expect(await target().observe(SINCE)).toEqual({ status: "not_yet", readyAtMs: READY + 3_000 });
		expect(fake.slept).toEqual([1_000, 1_000]);
	});

	it("waits a whole rate-limit window when a 429 has no Retry-After", async () => {
		fake.once(isQuery, tooMany(null));
		expect(await target().observe(SINCE)).toEqual({ status: "not_yet", readyAtMs: READY + 300_000 });
	});

	it("holds its own requests under the budget before the API has to refuse them", async () => {
		const budget = new RequestBudget(1, 300_000);
		expect(await target(budget).observe(SINCE)).toEqual({ status: "not_yet", readyAtMs: READY + 300_000 });
		expect(fake.requests.length).toBe(1);
	});

	it("is unavailable when the API refuses the query, and throws on a server error so the step retries", async () => {
		fake.once(isQuery, () => Response.json({ success: false, errors: [{ code: 10000, message: "Authentication error" }] }, { status: 403 }));
		expect(await target().observe(SINCE)).toEqual({ status: "unavailable", reason: "the telemetry query was refused (403): 10000 Authentication error" });
		fake.once(isQuery, () => Response.json({ success: false, errors: [] }, { status: 504 }));
		await expect(target().observe(SINCE)).rejects.toThrow(/answered 504/);
	});
});

describe("cloudflare target: perform", () => {
	const target = (fake: FakeCloudflare, scriptName = SCRIPT) => cloudflareTarget(sandbox(), { ...CONFIG, scriptName }, fake.deps());
	const outbox = (key: string) => sandbox().effectOutbox({ op: "read", key });

	it("rolls back to the previous version and records plan and receipt in the outbox", async () => {
		const effect = await applied("cf-roll");
		const fake = new FakeCloudflare(effect.appliedAtMs);
		expect(await target(fake).perform(effect)).toEqual({ key: "cf-roll/rollback_last_deploy", status: "performed", observedLines: 0 });
		expect(fake.deployments[0]).toBe("v1");
		expect(fake.requests.map((r) => [r.method, r.url])).toEqual([
			["GET", DEPLOYMENTS_URL],
			["POST", DEPLOYMENTS_URL],
		]);
		expect(fake.requests[1].body).toEqual({ strategy: "percentage", versions: [{ version_id: "v1", percentage: 100 }], annotations: { "workers/message": "cf-ai-triage rollback cf-roll/rollback_last_deploy" } });
		expect(await outbox("cf-roll/rollback_last_deploy")).toEqual({ key: "cf-roll/rollback_last_deploy", plan: { fromVersion: "v2", toVersion: "v1" }, receipt: { key: "cf-roll/rollback_last_deploy", status: "performed", observedLines: 0 } });
	});

	it("returns the settled receipt on a replay without calling Cloudflare", async () => {
		const effect = await applied("cf-replay");
		const fake = new FakeCloudflare(effect.appliedAtMs);
		const first = await target(fake).perform(effect);
		const again = new FakeCloudflare(effect.appliedAtMs);
		expect(await target(again).perform(effect)).toEqual(first);
		expect(again.requests).toEqual([]);
	});

	it("does not roll back twice when a retry finds its own rollback already live", async () => {
		const effect = await applied("cf-crash");
		const fake = new FakeCloudflare(effect.appliedAtMs);
		fake.once((r) => r.method === "POST", () => {
			fake.deployments.unshift("v1");
			return Response.json({ success: false, errors: [] }, { status: 502 });
		});
		await expect(target(fake).perform(effect)).rejects.toThrow(/answered 502/);
		expect(await outbox("cf-crash/rollback_last_deploy")).toMatchObject({ plan: { fromVersion: "v2", toVersion: "v1" }, receipt: null });

		expect(await target(fake).perform(effect)).toMatchObject({ status: "performed" });
		expect(fake.deployments).toEqual(["v1", "v2", "v1"]);
		expect(fake.requests.filter((r) => r.method === "POST").length).toBe(1);
	});

	it("skips when someone else deployed between the plan and the retry", async () => {
		const effect = await applied("cf-moved");
		const fake = new FakeCloudflare(effect.appliedAtMs);
		fake.once((r) => r.method === "POST", () => Response.json({ success: false, errors: [] }, { status: 500 }));
		await expect(target(fake).perform(effect)).rejects.toThrow();
		fake.deployments.unshift("v3");
		expect(await target(fake).perform(effect)).toEqual({ key: "cf-moved/rollback_last_deploy", status: "skipped", reason: "the active version is v3, not v2 as planned" });
	});

	it("records a rollback Cloudflare refuses, such as one across a Durable Object migration, as skipped", async () => {
		const effect = await applied("cf-refused");
		const fake = new FakeCloudflare(effect.appliedAtMs);
		fake.once((r) => r.method === "POST", () => Response.json({ success: false, errors: [{ code: 10211, message: "cannot roll back across a Durable Object migration" }] }, { status: 400 }));
		const receipt = await target(fake).perform(effect);
		expect(receipt).toEqual({ key: "cf-refused/rollback_last_deploy", status: "skipped", reason: "Cloudflare refused the rollback (400): 10211 cannot roll back across a Durable Object migration" });
		expect((await outbox(receipt.key))?.receipt).toEqual(receipt);
		expect(fake.deployments[0]).toBe("v2");
	});

	it("skips when there is no earlier version to roll back to", async () => {
		const effect = await applied("cf-first");
		const fake = new FakeCloudflare(effect.appliedAtMs);
		fake.deployments = ["v1"];
		expect(await target(fake).perform(effect)).toMatchObject({ status: "skipped", reason: "no earlier version to roll back to" });
	});

	it("never rolls back the Worker running the remediation, and acts on no other action", async () => {
		const self = await applied("cf-self");
		const fake = new FakeCloudflare(self.appliedAtMs);
		expect(await target(fake, "cf-ai-triage").perform(self)).toMatchObject({ status: "skipped", reason: "rolling back cf-ai-triage would replace the code running this remediation" });
		const other = await applied("cf-other", "cap_retries");
		expect(await target(fake).perform(other)).toMatchObject({ status: "skipped", reason: "cap_retries has no Cloudflare effect; only rollback_last_deploy does" });
		expect(fake.requests).toEqual([]);
	});

	it("refuses an effect that applyRemediation never recorded", async () => {
		const fake = new FakeCloudflare(T);
		await expect(target(fake).perform({ runId: "cf-unrecorded", actionId: "rollback_last_deploy", appliedAtMs: T })).rejects.toThrow("no outbox row for cf-unrecorded/rollback_last_deploy");
		expect(fake.requests).toEqual([]);
	});
});

describe("verify-healing after a skipped effect", () => {
	it("is inconclusive and escalates with the target's reason, leaving the KEDB alone", async () => {
		const effect = await applied("cf-skip-verify");
		const reason = "the target did not carry out the fix: Cloudflare refused the rollback (400): blocked";
		const verification = await sandbox().verifyHealing("cf-skip-verify", { appliedAtMs: effect.appliedAtMs, actionId: "rollback_last_deploy", templates: [], knownErrorId: null, notes: { summary: "", rootCause: "" }, observation: { status: "unavailable", reason } });
		expect(verification).toMatchObject({ verdict: "inconclusive", lines: 0, knownErrorId: null, health: { status: "HEALING" } });
		const checks = (await sandbox().guardChecks("cf-skip-verify")).filter((c) => c.phase === "verify");
		expect(checks.map(({ name, passed, detail }) => ({ name, passed, detail }))).toEqual([
			{ name: "post_action_telemetry", passed: false, detail: reason },
			{ name: "healing_verified", passed: false, detail: "inconclusive: health stays HEALING" },
			{ name: "kedb_update", passed: true, detail: "unchanged: nothing to judge the fix by" },
			{ name: "escalated_to_human", passed: false, detail: `${reason}; a human must check whether it worked` },
		]);
	});
});

describe("cloudflare target: toggle", () => {
	it("keeps visitor runs on the simulator even with the toggle on", () => {
		const on = { REMEDIATION_TARGET: "cloudflare" };
		expect(targetSpecFor({ scenario: "persists", sandbox: SID, operator: false }, on)).toEqual({ kind: "simulated", scenario: "persists" });
		expect(targetSpecFor({ scenario: "persists", sandbox: SID, operator: true }, on)).toEqual({ kind: "cloudflare" });
		expect(targetSpecFor({ scenario: "persists", sandbox: SID, operator: true }, {})).toEqual({ kind: "simulated", scenario: "persists" });
	});

	it("cannot be built without its settings, and none are bound in wrangler.jsonc", () => {
		expect(() => remediationTarget(sandbox(), { kind: "cloudflare" }, {})).toThrow("the cloudflare target needs CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN and REMEDIATION_TARGET_SCRIPT");
		expect(() => remediationTarget(sandbox(), { kind: "cloudflare" }, ENV, new FakeCloudflare(T).deps())).not.toThrow();
	});

	it("serves telemetry from the simulator while effects go to Cloudflare", async () => {
		await applied("cf-telemetry");
		const target = remediationTarget(sandbox(), { kind: "cloudflare" }, ENV, new FakeCloudflare(T).deps());
		expect(target.kind).toBe("cloudflare");
		expect(await target.collectTelemetry()).toEqual(await sandbox().collectTelemetry());
	});

	it("skips when the deployments list has no active version", async () => {
		const fake = new FakeCloudflare(T);
		fake.once(() => true, () => ok({ deployments: [] }));
		const effect = await applied("cf-empty");
		expect(await cloudflareTarget(sandbox(), CONFIG, fake.deps()).perform(effect)).toMatchObject({ status: "skipped", reason: "the active deployment is not one version at 100 percent" });
	});
});
