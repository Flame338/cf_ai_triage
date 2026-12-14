import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// The workers tests run the checkout API beside Triage. Miniflare runs an auxiliary Worker only as JavaScript, so build it first.
export default function setup() {
	const cwd = fileURLToPath(new URL("../target", import.meta.url));
	const wrangler = fileURLToPath(new URL("../node_modules/wrangler/bin/wrangler.js", import.meta.url));
	const result = spawnSync(process.execPath, [wrangler, "deploy", "--dry-run", "--outdir", "dist"], { cwd, encoding: "utf8" });
	if (result.status !== 0) throw new Error(`building target/ failed:\n${result.stdout}\n${result.stderr}`);
}
