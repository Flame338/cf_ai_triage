import { describe, expect, it } from "vitest";
import {
	activeVersion,
	ALLOWED_LATENESS_MS,
	CONTROL_WINDOW_MS,
	decodeRollbackPlan,
	describeErrors,
	LOG_RETENTION_MS,
	MAX_EVENTS_PER_REQUEST,
	OBSERVE_WINDOW_MS,
	parseEventsPage,
	planObservation,
	planRollback,
	RATE_LIMIT_REQUESTS,
	RATE_LIMIT_WINDOW_MS,
	RequestBudget,
	retryAtMs,
	rollbackDeployment,
	telemetryQuery,
} from "../../src/core/cloudflare-api";
import { decodeCloudflareConfig } from "../../src/core/cloudflare-config";

const T = Date.UTC(2026, 11, 14, 12);
const event = (id: string, level: string, extra: Record<string, unknown> = {}) => ({ timestamp: T, $metadata: { id, level, ...extra } });
const page = (events: unknown[]) => ({ success: true, errors: [], result: { events: { count: events.length, events } } });
const deployments = (...versions: Array<Array<[string, number]>>) => ({
	success: true,
	result: { deployments: versions.map((v, i) => ({ id: `d${i}`, strategy: "percentage", versions: v.map(([version_id, percentage]) => ({ version_id, percentage })) })) },
});

describe("API limits", () => {
	it("match the documented Workers Observability limits", () => {
		expect(MAX_EVENTS_PER_REQUEST).toBe(2_000);
		expect(RATE_LIMIT_REQUESTS).toBe(1_200);
		expect(RATE_LIMIT_WINDOW_MS).toBe(300_000);
		expect(LOG_RETENTION_MS).toBe(7 * 86_400_000);
	});
});

describe("planObservation", () => {
	const since = { appliedAtMs: T, incidentStartedAtMs: T - 60_000 };
	const readyAt = T + OBSERVE_WINDOW_MS + ALLOWED_LATENESS_MS;

	it("says not yet until the window plus its allowed lateness has passed", () => {
		expect(planObservation(since, readyAt - 1)).toEqual({ status: "not_yet", readyAtMs: readyAt });
		expect(planObservation(since, T)).toEqual({ status: "not_yet", readyAtMs: readyAt });
	});

	it("reads the window after the fix and a control period ending when the incident began", () => {
		expect(planObservation(since, readyAt)).toEqual({
			status: "ready",
			window: { from: T, to: T + OBSERVE_WINDOW_MS },
			control: { from: T - 60_000 - CONTROL_WINDOW_MS, to: T - 60_000 },
		});
	});

	it("never lets the control period overlap the fix", () => {
		const plan = planObservation({ appliedAtMs: T, incidentStartedAtMs: T + 1 }, readyAt);
		expect(plan).toMatchObject({ status: "ready", control: { to: T } });
	});

	it("is unavailable once the control period is older than the 7-day log retention", () => {
		const controlFrom = since.incidentStartedAtMs - CONTROL_WINDOW_MS;
		expect(planObservation(since, controlFrom + LOG_RETENTION_MS)).toMatchObject({ status: "ready" });
		expect(planObservation(since, controlFrom + LOG_RETENTION_MS + 1)).toEqual({
			status: "unavailable",
			reason: `Workers logs are kept for 7 days, and the control period from ${new Date(controlFrom).toISOString()} has expired`,
		});
	});
});

describe("telemetryQuery", () => {
	it("asks for up to 2,000 events of one script, and pages by the last event id", () => {
		const range = { from: 1, to: 2 };
		expect(telemetryQuery("api", range, null)).toEqual({
			queryId: "cf-ai-triage-observe-1-2",
			timeframe: range,
			view: "events",
			limit: 2_000,
			parameters: { filterCombination: "and", filters: [{ kind: "filter", key: "$metadata.service", operation: "eq", type: "string", value: "api" }] },
		});
		expect(telemetryQuery("api", range, "ev-9")).toMatchObject({ offset: "ev-9", offsetDirection: "next" });
	});
});

describe("parseEventsPage", () => {
	it("counts warn, error and fatal lines, and lines carrying an error, as failing", () => {
		const parsed = parseEventsPage(page([event("1", "info"), event("2", "WARN"), event("3", "error"), event("4", "log", { error: "boom" }), event("5", "debug", { error: "" }), event("6", "fatal"), event("7", "warning")]));
		expect(parsed).toEqual({ ok: true, value: { count: { lines: 7, failing: 5 }, lastId: "7", full: false } });
	});

	it("marks a page of 2,000 events full, so the caller asks for the next", () => {
		const events = Array.from({ length: 2_000 }, (_, i) => event(`e${i}`, "info"));
		expect(parseEventsPage(page(events))).toMatchObject({ ok: true, value: { lastId: "e1999", full: true, count: { lines: 2_000, failing: 0 } } });
		expect(parseEventsPage(page(events.slice(1)))).toMatchObject({ ok: true, value: { full: false } });
	});

	it("tolerates events without metadata", () => {
		expect(parseEventsPage(page([{}, null, { $metadata: { level: 3 } }]))).toEqual({ ok: true, value: { count: { lines: 3, failing: 0 }, lastId: null, full: false } });
	});

	it("rejects an answer that is not a successful events view", () => {
		expect(parseEventsPage({ success: false, errors: [{ code: 10000, message: "Authentication error" }] })).toEqual({ ok: false, error: "unexpected telemetry answer: 10000 Authentication error" });
		expect(parseEventsPage({ success: true, result: { calculations: [] } })).toMatchObject({ ok: false });
		expect(parseEventsPage(null)).toEqual({ ok: false, error: "unexpected telemetry answer: no error message" });
	});
});

describe("retryAtMs", () => {
	it("reads delay-seconds and HTTP dates, and waits a whole window without either", () => {
		expect(retryAtMs("30", T)).toBe(T + 30_000);
		expect(retryAtMs(" 0 ", T)).toBe(T);
		expect(retryAtMs(new Date(T + 90_000).toUTCString(), T)).toBe(T + 90_000);
		expect(retryAtMs(new Date(T - 90_000).toUTCString(), T)).toBe(T);
		expect(retryAtMs(null, T)).toBe(T + RATE_LIMIT_WINDOW_MS);
		expect(retryAtMs("soon", T)).toBe(T + RATE_LIMIT_WINDOW_MS);
	});
});

describe("RequestBudget", () => {
	it("allows the limit per sliding window and says when the oldest request leaves it", () => {
		const budget = new RequestBudget(2, 1_000);
		expect(budget.take(0)).toEqual({ ok: true });
		expect(budget.take(400)).toEqual({ ok: true });
		expect(budget.take(999)).toEqual({ ok: false, retryAtMs: 1_000 });
		expect(budget.take(1_000)).toEqual({ ok: true });
		expect(budget.take(1_100)).toEqual({ ok: false, retryAtMs: 1_400 });
	});

	it("defaults to 1,200 requests per 5 minutes", () => {
		const budget = new RequestBudget();
		for (let i = 0; i < 1_200; i++) expect(budget.take(T).ok).toBe(true);
		expect(budget.take(T + RATE_LIMIT_WINDOW_MS - 1)).toEqual({ ok: false, retryAtMs: T + RATE_LIMIT_WINDOW_MS });
	});
});

describe("planRollback", () => {
	it("rolls back from the active version to the newest different one", () => {
		expect(planRollback(deployments([["v3", 100]], [["v3", 100]], [["v2", 100]]))).toEqual({ ok: true, value: { fromVersion: "v3", toVersion: "v2" } });
	});

	it("skips split deployments as rollback targets", () => {
		expect(planRollback(deployments([["v3", 100]], [["v2", 50], ["v1", 50]], [["v1", 100]]))).toEqual({ ok: true, value: { fromVersion: "v3", toVersion: "v1" } });
	});

	it("refuses when the active deployment is split or nothing earlier exists", () => {
		expect(planRollback(deployments([["v3", 90], ["v2", 10]], [["v2", 100]]))).toEqual({ ok: false, error: "the active deployment is not one version at 100 percent" });
		expect(planRollback(deployments([["v3", 100]], [["v3", 100]]))).toEqual({ ok: false, error: "no earlier version to roll back to" });
		expect(planRollback(deployments())).toMatchObject({ ok: false });
		expect(planRollback({ success: false, errors: [{ code: 10007, message: "script not found" }] })).toEqual({ ok: false, error: "unexpected deployments answer: 10007 script not found" });
	});

	it("names the active version, and a deployment body that rolls back to the plan", () => {
		expect(activeVersion(deployments([["v2", 100]], [["v3", 100]]))).toBe("v2");
		expect(activeVersion(deployments([["v2", 50], ["v3", 50]]))).toBeNull();
		expect(activeVersion({})).toBeNull();
		expect(rollbackDeployment({ fromVersion: "v3", toVersion: "v2" }, "run-1/rollback_last_deploy")).toEqual({
			strategy: "percentage",
			versions: [{ version_id: "v2", percentage: 100 }],
			annotations: { "workers/message": "cf-ai-triage rollback run-1/rollback_last_deploy" },
		});
	});

	it("decodes a stored plan", () => {
		expect(decodeRollbackPlan({ fromVersion: "a", toVersion: "b" })).toEqual({ fromVersion: "a", toVersion: "b" });
		expect(decodeRollbackPlan({ fromVersion: "a" })).toBeNull();
	});
});

describe("decodeCloudflareConfig", () => {
	const env = { CLOUDFLARE_ACCOUNT_ID: "acct", CLOUDFLARE_API_TOKEN: "tok", REMEDIATION_TARGET_SCRIPT: "api" };

	it("needs the account, a token and the script to act on", () => {
		expect(decodeCloudflareConfig(env)).toEqual({ ok: true, value: { accountId: "acct", apiToken: "tok", scriptName: "api" } });
		for (const name of Object.keys(env)) {
			expect(decodeCloudflareConfig({ ...env, [name]: "" })).toMatchObject({ ok: false });
			expect(decodeCloudflareConfig({ ...env, [name]: undefined })).toMatchObject({ ok: false });
		}
		expect(decodeCloudflareConfig(null)).toMatchObject({ ok: false });
	});
});

describe("describeErrors", () => {
	it("joins codes and messages", () => {
		expect(describeErrors({ errors: [{ code: 1, message: "a" }, { message: "b" }, "x"] })).toBe("1 a; b");
		expect(describeErrors({ errors: [] })).toBe("no error message");
	});
});
