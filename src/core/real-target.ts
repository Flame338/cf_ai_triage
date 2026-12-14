import { buildSeed, type Document, type FailureType, type SimulatedFailureType } from "./seed";
import { TARGET_SERVICE, type TargetError, type TargetRequest } from "./target-api";

export type RealFailureType = Exclude<FailureType, SimulatedFailureType>;

export const REAL_FAILURE_LABELS: Record<RealFailureType, string> = { bad_config_deploy: "bad config deploy on the checkout API" };

const REAL_RUNBOOKS: readonly Omit<Document, "kind" | "createdAtMs">[] = [
	{
		id: "rb-bad-config-deploy",
		failureType: "bad_config_deploy",
		title: "Bad config deploy: pricing throws after a config push",
		body:
			"Symptoms: right after a config version is deployed, the checkout API answers 500 on every price request, and its error log shows a TypeError " +
			"such as 'discount.toFixed is not a function' tagged with the new config version. The code did not change; a field changed type, " +
			"for example a discount stored as the string '15%' where the pricing code expects a number. " +
			"Mitigate by rolling back the config to the previous version, then confirm the 5xx rate returns to zero with a fresh burst of requests. " +
			"Fix forward by validating config fields at deploy time, not at request time.",
	},
];

/** The simulated corpus plus the real failure's runbook, dated after it so the seeded documents stay as they were. */
export function buildCorpus(): Document[] {
	const seed = buildSeed();
	const newest = Math.max(...seed.map((d) => d.createdAtMs));
	return [...seed, ...REAL_RUNBOOKS.map((rb) => ({ ...rb, kind: "runbook" as const, createdAtMs: newest + 1 }))];
}

/** Turns the target's error rows into log lines Triage can index, template and summarize like any burst. */
export function errorLines(errors: readonly TargetError[], idPrefix: string): Document[] {
	return errors.map((error, i) => ({
		id: `${idPrefix}${String(i + 1).padStart(2, "0")}`,
		kind: "log",
		failureType: "bad_config_deploy",
		title: `${TARGET_SERVICE} ERROR`,
		body: `${new Date(error.atMs).toISOString()} ERROR ${error.route} failed: ${error.message} (config v${error.configVersion})`,
		createdAtMs: error.atMs,
	}));
}

export function requestLines(requests: readonly TargetRequest[], idPrefix: string): Document[] {
	return [...requests].sort((a, b) => a.atMs - b.atMs).map((request) => {
		const level = request.status >= 500 ? "ERROR" : request.status >= 400 ? "WARN" : "INFO";
		const config = request.configVersion === null ? "" : ` (config v${request.configVersion})`;
		return {
			id: `${idPrefix}${String(request.atMs).padStart(15, "0")}-${request.requestId}`,
			kind: "log",
			failureType: request.status >= 500 ? "bad_config_deploy" : null,
			title: `${TARGET_SERVICE} ${level}`,
			body: `${new Date(request.atMs).toISOString()} ${level} ${request.route} ${request.status}${config}`,
			createdAtMs: request.atMs,
		};
	});
}
