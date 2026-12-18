import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildSync } from "esbuild";

const result = buildSync({
	entryPoints: ["scripts/eval-runner.ts"],
	bundle: true,
	write: false,
	platform: "node",
	format: "esm",
	target: "node20",
});

const dir = mkdtempSync(join(tmpdir(), "cf-ai-triage-eval-"));
const outfile = join(dir, "eval-runner.mjs");

try {
	writeFileSync(outfile, result.outputFiles[0].text, "utf8");
	const run = spawnSync(process.execPath, [outfile, ...process.argv.slice(2)], {
		stdio: "inherit",
	});
	process.exitCode = run.status ?? 1;
} finally {
	rmSync(dir, { recursive: true, force: true });
}
