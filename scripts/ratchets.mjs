// Baselines that may only tighten. check-architecture.mjs fails when code exceeds one, and when one is looser than the code needs.

// Line budgets for src/ modules over RATCHET_FLOOR lines. A module may shrink; lower its budget once it has more than RATCHET_SLACK lines to spare.
export const RATCHET_FLOOR = 250;
export const RATCHET_SLACK = 15;
export const MODULE_LINE_BUDGETS = {
	"src/core/boundaries.ts": 275,
	"src/core/seed.ts": 331,
	"src/remediation/kedb.ts": 316,
	"src/triage/durable-object.ts": 289,
};

// Step names are persisted per Workflow instance: a renamed step re-runs in every instance already past it.
// Add new names here; move a removed name to RETIRED_WORKFLOW_STEPS rather than reusing it.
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
