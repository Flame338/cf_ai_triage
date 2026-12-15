export const RATCHET_FLOOR = 250;
export const RATCHET_SLACK = 15;
export const MODULE_LINE_BUDGETS = {
	"src/core/boundaries.ts": 283,
	"src/core/seed.ts": 331,
	"src/remediation/kedb.ts": 268,
	"src/triage/durable-object.ts": 306,
};

// Step names are persisted per Workflow instance: a renamed step re-runs in every instance already past it.
export const WORKFLOW_STEPS = [
	"collect-telemetry",
	"kedb-lookup",
	"decide-approval",
	"record-approval",
	"apply-remediation",
	"emit-post-action",
	"stabilize",
	"observe-healing",
	"await-lateness",
	"observe-late",
	"verify-healing",
	"luxcore-search",
	"llama-diagnose",
	"await-approval",
	"read-health",
	"decide-unreachable",
];
export const RETIRED_WORKFLOW_STEPS = [];

export const TRUST_BOUNDARIES = {
	"target/src/pricing.ts": { reads: 1, reason: "trustPushedConfig is the demo's fault: nothing checks a pushed config, so release v2's string discount reaches the pricing code." },
	"web/src/lib/api.ts": { reads: 1, reason: "trustServer: the console reads only its own deploy's /api, whose types come from src/core." },
};
