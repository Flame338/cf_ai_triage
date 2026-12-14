export const RATCHET_FLOOR = 250;
export const RATCHET_SLACK = 15;
export const MODULE_LINE_BUDGETS = {
	"src/core/boundaries.ts": 255,
	"src/core/seed.ts": 331,
	"src/remediation/kedb.ts": 280,
	"src/triage/durable-object.ts": 260,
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
	"verify-healing",
	"luxcore-search",
	"llama-diagnose",
	"await-approval",
];
export const RETIRED_WORKFLOW_STEPS = [];
