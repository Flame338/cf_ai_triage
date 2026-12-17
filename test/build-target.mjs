import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// The workers and target tests run auxiliary Workers alongside the entrypoint under test.
// Miniflare loads auxiliary Workers as JavaScript, so bundle upstream/ first, then target/.
export default function setup() {
	const wrangler = fileURLToPath(new URL("../node_modules/wrangler/bin/wrangler.js", import.meta.url));
	for (const folder of ["upstream", "target"]) {
		const cwd = fileURLToPath(new URL(`../${folder}`, import.meta.url));
		const result = spawnSync(process.execPath, [wrangler, "deploy", "--dry-run", "--outdir", "dist"], { cwd, encoding: "utf8" });
		if (result.status !== 0) throw new Error(`building ${folder}/ failed:\n${result.stdout}\n${result.stderr}`);
	}
}
