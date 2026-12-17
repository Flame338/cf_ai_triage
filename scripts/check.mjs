import { spawnSync } from "node:child_process";

const steps = [
	{ name: "typecheck:worker", args: ["node_modules/typescript/bin/tsc", "--noEmit"] },
	{ name: "typecheck:test", args: ["node_modules/typescript/bin/tsc", "--noEmit", "-p", "tsconfig.test.json"] },
	{ name: "typecheck:target", args: ["node_modules/typescript/bin/tsc", "--noEmit", "-p", "target/tsconfig.json"] },
	{ name: "typecheck:upstream", args: ["node_modules/typescript/bin/tsc", "--noEmit", "-p", "upstream/tsconfig.json"] },
	{ name: "architecture", args: ["scripts/check-architecture.mjs"] },
	{ name: "web:check", cwd: "web", args: ["node_modules/@sveltejs/kit/svelte-kit.js", "sync"], then: ["node_modules/svelte-check/bin/svelte-check", "--tsconfig", "./tsconfig.json", "--fail-on-warnings", "--output", "machine"] },
	// The workers tests load wrangler.jsonc, whose assets directory is the console build.
	{ name: "web:build", cwd: "web", args: ["node_modules/vite/bin/vite.js", "build", "--logLevel", "warn"] },
	{ name: "vitest:unit", args: ["node_modules/vitest/vitest.mjs", "run", "--project", "unit", "--reporter=dot", "--silent"] },
	{ name: "vitest:workers", args: ["node_modules/vitest/vitest.mjs", "run", "--project", "workers", "--reporter=dot", "--silent"] },
	{ name: "vitest:target", args: ["node_modules/vitest/vitest.mjs", "run", "--project", "target", "--reporter=dot", "--silent"] },
	{ name: "vitest:upstream", args: ["node_modules/vitest/vitest.mjs", "run", "--project", "upstream", "--reporter=dot", "--silent"] },
];

for (const step of steps) {
	let result = spawnSync(process.execPath, step.args, { encoding: "utf8", cwd: step.cwd });
	if (result.status === 0 && step.then) result = spawnSync(process.execPath, step.then, { encoding: "utf8", cwd: step.cwd });
	if (result.status !== 0) {
		console.error(`check failed at [${step.name}]`);
		if (result.stdout?.trim()) console.error(result.stdout.trim());
		if (result.stderr?.trim()) console.error(result.stderr.trim());
		process.exit(result.status ?? 1);
	}
}

console.log(`check: ok (${steps.map((s) => s.name).join(", ")})`);
