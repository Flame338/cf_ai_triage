import {
	activeVersion,
	API_BASE,
	describeErrors,
	MAX_PAGES_PER_COUNT,
	parseEventsPage,
	planObservation,
	planRollback,
	retryAtMs,
	rollbackDeployment,
	SELF_SCRIPT_NAME,
	telemetryQuery,
	type Range,
	type RequestBudget,
} from "../core/cloudflare-api";
import type { CloudflareConfig } from "../core/cloudflare-config";
import { effectKey, type Effect, type EffectReceipt, type LineCount, type Observation, type RemediationTarget, type Since } from "../core/effects";
import type { OutboxCommand, OutboxRow } from "../store/outbox";

export interface OutboxPort {
	effectOutbox(command: OutboxCommand): Promise<OutboxRow | null>;
}

export interface HttpDeps {
	fetch: (input: string, init: RequestInit) => Promise<Response>;
	now: () => number;
	sleep: (ms: number) => Promise<void>;
	budget: RequestBudget;
}

type Answer = { kind: "ok"; body: unknown } | { kind: "limited"; retryAtMs: number } | { kind: "refused"; status: number; body: unknown };
type NotObserved = Exclude<Observation, { status: "observed" }>;

/** A 429 whose Retry-After is this short is waited out inside the call; a longer one ends it. */
const MAX_INLINE_WAIT_MS = 10_000;
const MAX_ATTEMPTS = 3;
const TELEMETRY_PATH = "/workers/observability/telemetry/query";

/**
 * The real adapter: observes a Worker through the Workers Observability Telemetry API and rolls it back through the
 * deployments API. Telemetry collection stays with the simulator for now, so target.ts supplies collectTelemetry.
 */
export function cloudflareTarget(outbox: OutboxPort, config: CloudflareConfig, deps: HttpDeps): Omit<RemediationTarget, "collectTelemetry"> {
	const call = async (method: "GET" | "POST", path: string, body?: unknown): Promise<Answer> => {
		for (let attempt = 1; ; attempt++) {
			const slot = deps.budget.take(deps.now());
			let retryAt: number;
			if (slot.ok) {
				const response = await deps.fetch(`${API_BASE}/accounts/${encodeURIComponent(config.accountId)}${path}`, {
					method,
					headers: { Authorization: `Bearer ${config.apiToken}`, "Content-Type": "application/json" },
					body: body === undefined ? undefined : JSON.stringify(body),
				});
				const parsed: unknown = await response.json().catch(() => null);
				if (response.ok) return { kind: "ok", body: parsed };
				if (response.status >= 500) throw new Error(`Cloudflare API ${method} ${path} answered ${response.status}: ${describeErrors(parsed)}`);
				if (response.status !== 429) return { kind: "refused", status: response.status, body: parsed };
				retryAt = retryAtMs(response.headers.get("Retry-After"), deps.now());
			} else {
				retryAt = slot.retryAtMs;
			}
			const wait = retryAt - deps.now();
			if (attempt >= MAX_ATTEMPTS || wait > MAX_INLINE_WAIT_MS) return { kind: "limited", retryAtMs: retryAt };
			await deps.sleep(Math.max(wait, 0));
		}
	};

	const count = async (range: Range): Promise<LineCount | NotObserved> => {
		const total = { lines: 0, failing: 0 };
		let offset: string | null = null;
		for (let page = 0; page < MAX_PAGES_PER_COUNT; page++) {
			const answer = await call("POST", TELEMETRY_PATH, telemetryQuery(config.scriptName, range, offset));
			if (answer.kind === "limited") return { status: "not_yet", readyAtMs: answer.retryAtMs };
			if (answer.kind === "refused") return { status: "unavailable", reason: `the telemetry query was refused (${answer.status}): ${describeErrors(answer.body)}` };
			const parsed = parseEventsPage(answer.body);
			if (!parsed.ok) throw new Error(parsed.error);
			total.lines += parsed.value.count.lines;
			total.failing += parsed.value.count.failing;
			if (!parsed.value.full || parsed.value.lastId === null) break;
			offset = parsed.value.lastId;
		}
		return total;
	};

	return {
		kind: "cloudflare",

		async observe(since: Since): Promise<Observation> {
			const plan = planObservation(since, deps.now());
			if (plan.status !== "ready") return plan;
			const window = await count(plan.window);
			if ("status" in window) return window;
			const control = await count(plan.control);
			if ("status" in control) return control;
			return { status: "observed", window, control };
		},

		/**
		 * The rollback API takes no idempotency key, so the outbox row stands in for one: the plan (from and to version)
		 * is written once before the call, and a retry that finds the target version already active settles without a second rollback.
		 */
		async perform(effect: Effect): Promise<EffectReceipt> {
			const key = effectKey(effect);
			const row = await outbox.effectOutbox({ op: "read", key });
			if (row === null) throw new Error(`no outbox row for ${key}: applyRemediation did not record this effect`);
			if (row.receipt !== null) return row.receipt;
			const settle = async (receipt: EffectReceipt) => (await outbox.effectOutbox({ op: "settle", key, receipt }))?.receipt ?? receipt;
			const skip = (reason: string) => settle({ key, status: "skipped", reason });
			const performed = () => settle({ key, status: "performed", observedLines: 0 });

			if (effect.actionId !== "rollback_last_deploy") return skip(`${effect.actionId} has no Cloudflare effect; only rollback_last_deploy does`);
			if (config.scriptName === SELF_SCRIPT_NAME) return skip(`rolling back ${SELF_SCRIPT_NAME} would replace the code running this remediation`);

			const path = `/workers/scripts/${encodeURIComponent(config.scriptName)}/deployments`;
			const listed = await call("GET", path);
			if (listed.kind === "limited") throw new Error(`rate limited listing deployments until ${new Date(listed.retryAtMs).toISOString()}`);
			if (listed.kind === "refused") return skip(`Cloudflare refused to list deployments (${listed.status}): ${describeErrors(listed.body)}`);

			let plan = row.plan;
			if (plan === null) {
				const planned = planRollback(listed.body);
				if (!planned.ok) return skip(planned.error);
				plan = (await outbox.effectOutbox({ op: "plan", key, plan: planned.value }))?.plan ?? planned.value;
			}
			const active = activeVersion(listed.body);
			if (active === plan.toVersion) return performed();
			if (active !== plan.fromVersion) return skip(`the active version is ${active ?? "a split deployment"}, not ${plan.fromVersion} as planned`);

			const deployed = await call("POST", path, rollbackDeployment(plan, key));
			if (deployed.kind === "limited") throw new Error(`rate limited rolling back until ${new Date(deployed.retryAtMs).toISOString()}`);
			if (deployed.kind === "refused") return skip(`Cloudflare refused the rollback (${deployed.status}): ${describeErrors(deployed.body)}`);
			return performed();
		},
	};
}
