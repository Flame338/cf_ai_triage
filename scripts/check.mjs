// Single token-efficient verification gate: typecheck, architecture fitness, unit tests on Node, workers tests on workerd.
// Quiet on pass; prints only the failing step's output on error.
import { spawnSync } from "node:child_process";

const steps = [
	{ name: "typecheck:worker", args: ["node_modules/typescript/bin/tsc", "--noEmit"] },
	{ name: "typecheck:test", args: ["node_modules/typescript/bin/tsc", "--noEmit", "-p", "tsconfig.test.json"] },
	{ name: "architecture", args: ["scripts/check-architecture.mjs"] },
	// Unit tests first: a broken pure function fails in under a second, before workerd boots.
	{ name: "vitest:unit", args: ["node_modules/vitest/vitest.mjs", "run", "--project", "unit", "--reporter=dot", "--silent"] },
	{ name: "vitest:workers", args: ["node_modules/vitest/vitest.mjs", "run", "--project", "workers", "--reporter=dot", "--silent"] },
];

for (const step of steps) {
	const result = spawnSync(process.execPath, step.args, { encoding: "utf8" });
	if (result.status !== 0) {
		console.error(`check failed at [${step.name}]`);
		if (result.stdout?.trim()) console.error(result.stdout.trim());
		if (result.stderr?.trim()) console.error(result.stderr.trim());
		process.exit(result.status ?? 1);
	}
}

console.log(`check: ok (${steps.map((s) => s.name).join(", ")})`);
