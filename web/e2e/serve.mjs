import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const root = fileURLToPath(new URL("../..", import.meta.url));
const at = (path) => fileURLToPath(new URL(path, new URL("../../", import.meta.url)));
const port = process.env.E2E_PORT ?? "8797";
const dir = ".wrangler/e2e";
const shell = process.platform === "win32";

rmSync(at(dir), { recursive: true, force: true });
mkdirSync(at(dir), { recursive: true });

const triage = ts.parseConfigFileTextToJson("wrangler.jsonc", readFileSync(at("wrangler.jsonc"), "utf8")).config;
delete triage.$schema;
delete triage.build;
delete triage.previews;
delete triage.ai;
triage.main = "../../src/index.ts";
triage.assets.directory = "../../web/build";
triage.services = [...triage.services, { binding: "AI", service: "cf-ai-triage-ai-stub" }];
writeFileSync(at(`${dir}/triage.json`), JSON.stringify(triage, null, "\t"));
writeFileSync(at(`${dir}/ai-stub.json`), JSON.stringify({ name: "cf-ai-triage-ai-stub", main: "../../web/e2e/ai-stub.mjs", compatibility_date: triage.compatibility_date }, null, "\t"));

if (process.env.E2E_SKIP_BUILD !== "1") {
	const built = spawnSync("npm", ["run", "build:web"], { cwd: root, stdio: "inherit", shell });
	if (built.status !== 0) process.exit(built.status ?? 1);
}

const args = [
	"wrangler",
	"dev",
	"-c",
	`${dir}/triage.json`,
	"-c",
	"target/wrangler.jsonc",
	"-c",
	"upstream/wrangler.jsonc",
	"-c",
	`${dir}/ai-stub.json`,
	"--local",
	"--port",
	port,
	"--inspector-port",
	"9239",
	"--persist-to",
	`${dir}/state`,
	"--show-interactive-dev-session=false",
	"--var",
	"SESSION_SECRET:e2e-session-secret",
	"--var",
	"VERIFY_STABILIZATION_SECONDS:1",
	"--var",
	`TARGET_PUBLIC_ORIGIN:http://localhost:${port}`,
];
const child = spawn("npx", args, { cwd: root, stdio: "inherit", shell });
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal));
child.on("exit", (code) => process.exit(code ?? 0));
