// Architectural fitness functions for cf_ai_triage.
// Exits 0 silently on pass; prints remediation-bearing diagnostics on failure.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { LAYERS } from "./layers.mjs";
import { parseTree, root } from "./ts-surface.mjs";

const ALLOWED_ROOT_JSON = new Set(["package.json", "package-lock.json", "tsconfig.json", "tsconfig.test.json"]);
const MAX_MODULE_LINES = 350;
const SIZE_EXEMPT = new Set(["src/luxcore/index.ts"]);

const CORE_FORBIDDEN = /\b(SqlStorage|DurableObjectState|DurableObjectStorage|WorkflowStep|WorkflowEvent|Env)\b/;
const WORKFLOW_STEP_METHODS = new Set(["do", "sleep", "sleepUntil", "waitForEvent"]);
const DOC_FILES = ["AGENTS.md", "CLAUDE.md", "src/luxcore/README.md", ...readdirSync(join(root, "docs")).map((f) => `docs/${f}`)];
// Gitignored build outputs: docs may name them, but a clean checkout has not built them yet.
const BUILD_OUTPUTS = ["web/build"];
const REPO_PATH = /^(src|scripts|test|docs|web|\.github|\.githooks|\.claude)\/[\w./-]*$/;

const violations = [];
function fail(rule, file, line, message, fix) {
	violations.push(`[${rule}] ${line ? `${file}:${line}` : file} ${message}\n  Fix: ${fix}`);
}

const src = parseTree("src");
const tests = parseTree("test");
const layerOf = (path) => LAYERS.find((l) => path === l.path || path.startsWith(l.path));

// Root hygiene: no stray JSON dumps (context rot).
for (const entry of readdirSync(root)) {
	if (entry.endsWith(".json") && !ALLOWED_ROOT_JSON.has(entry)) {
		fail("no-stray-root-json", entry, null, "Stray JSON file in repo root.", `Delete ${entry} or move fixtures into test/fixtures/ so agent searches do not ingest raw dumps.`);
	}
}

for (const mod of src) {
	const lines = mod.text.split(/\r?\n/);
	if (!SIZE_EXEMPT.has(mod.path) && lines.length > MAX_MODULE_LINES) {
		fail("module-size", mod.path, lines.length, `Exceeds ${MAX_MODULE_LINES} lines (${lines.length}).`, `Split ${mod.path} along a seam inside its own folder.`);
	}
	const code = mod.text.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\r\n]/g, " ")).split(/\r?\n/);
	code.forEach((line, idx) => {
		const n = idx + 1;
		if (/\bfrom\s+["']node:/.test(line) || /\brequire\s*\(/.test(line)) {
			fail("workers-only-imports", mod.path, n, "Node.js import in Worker source.", "Use Web Standard APIs in src/ or move Node-only tooling to scripts/.");
		}
		if (!mod.path.startsWith("src/luxcore/") && /luxcore\.(mjs|wasm)/.test(line)) {
			fail("luxcore-boundary", mod.path, n, "Direct import of generated LuxCore artifact.", 'Import from "../luxcore" instead of referencing luxcore.mjs or luxcore.wasm directly.');
		}
		const stripped = line.replace(/\/\/.*$/, "").replace(/`[^`]*`/g, "").replace(/"[^"]*"/g, "").replace(/'[^']*'/g, "");
		if (/\bas\s+(?!const\b)[A-Za-z_{\[]/.test(stripped)) {
			fail("no-type-assertions", mod.path, n, "Type assertion (`as`) bypasses boundary parsing.", "Parse and narrow the value in src/core/boundaries.ts instead of casting with `as`.");
		}
		const named = line.match(/\b(MY_DURABLE_OBJECT|AI_BUDGET)\.getByName\(\s*([^,)]*)/);
		if (named && !(named[1] === "MY_DURABLE_OBJECT" ? /^`sandbox:\$\{/.test(named[2]) : named[2] === "AI_BUDGET_NAME")) {
			fail(
				"sandbox-naming",
				mod.path,
				n,
				named[1] === "MY_DURABLE_OBJECT" ? `MY_DURABLE_OBJECT.getByName(${named[2]}) reaches an object outside the visitor's sandbox.` : `AI_BUDGET.getByName(${named[2]}) is not the one global budget.`,
				named[1] === "MY_DURABLE_OBJECT"
					? "Name the object `sandbox:${sid}` with a sid from resolveSession in src/http/session.ts (or a run's params.sandbox), so one visitor never reads another's state."
					: "Use AI_BUDGET_NAME from src/core/budget.ts; a second budget object would split the global count and lift the daily cap.",
			);
		}
		if (mod.path.startsWith("src/core/") && CORE_FORBIDDEN.test(line.replace(/\/\/.*$/, ""))) {
			fail("pure-core", mod.path, n, `Functional Core names a runtime handle (${line.match(CORE_FORBIDDEN)[1]}).`, "Pass plain data into src/core/ and keep storage, workflow and binding handles in a shell folder.");
		}
	});
}

for (const mod of src) {
	const layer = layerOf(mod.path);
	if (!layer) {
		fail("layer-unknown", mod.path, null, "Module is outside every layer.", `Move it into one of ${LAYERS.map((l) => l.path).join(", ")}, or add a layer to LAYERS in scripts/check-architecture.mjs.`);
		continue;
	}
	for (const imp of mod.imports) {
		if (imp.spec.startsWith("cloudflare:")) {
			if (!layer.mayImportCloudflare) fail("runtime-import", mod.path, imp.line, `${layer.path} may not import ${imp.spec}.`, "Keep Workers runtime classes in src/triage/ or src/remediation/; give this layer plain data.");
			continue;
		}
		if (!imp.path.startsWith("src/")) continue;
		const target = layerOf(imp.path);
		if (target === layer || layer.mayImport.includes(target?.path)) continue;
		fail("layer-direction", mod.path, imp.line, `${layer.path} may not import ${imp.path}.`, `Allowed: its own folder${layer.mayImport.length ? ` and ${layer.mayImport.join(", ")}` : ""}. Move the shared code down a layer.`);
	}
}

for (const mod of tests) {
	if (!mod.path.startsWith("test/unit/")) continue;
	for (const imp of mod.imports) {
		const ok = imp.spec === "vitest" || imp.path.startsWith("src/core/");
		if (!ok) fail("unit-tier", mod.path, imp.line, `Unit test imports ${imp.spec}.`, "Unit tests run on Node: import only vitest and src/core/. Move tests that need workerd to test/workers/.");
	}
}

const imported = new Set(tests.concat(src).flatMap((m) => m.imports.flatMap((i) => i.names.map((n) => `${i.path}#${n}`))));
for (const mod of src) {
	if (mod.path === "src/index.ts") continue;
	for (const exp of mod.exports) {
		const isType = typeof exp.signature === "string" && /^(interface|type|enum) /.test(exp.signature);
		if (isType || imported.has(`${mod.path}#${exp.name}`) || imported.has(`${mod.path}#*`)) continue;
		const uses = (mod.text.match(new RegExp(`\\b${exp.name}\\b`, "g")) ?? []).length;
		fail("dead-export", mod.path, exp.line, `${exp.name} is exported but no module imports it.`, uses > 1 ? `Drop the export keyword from ${exp.name}.` : `Delete ${exp.name}; nothing uses it.`);
	}
}

const schema = src.find((m) => m.path === "src/store/schema.ts");
const queries = src.filter((m) => m !== schema).map((m) => m.text).join("\n");
for (const [, table] of schema.text.matchAll(/^CREATE TABLE IF NOT EXISTS (\w+) \(/gm)) {
	if (!new RegExp(`\\b(FROM|INTO|UPDATE|JOIN)\\s+${table}\\b`, "i").test(queries)) {
		fail("dead-schema", schema.path, null, `Table ${table} is created but never queried.`, `Remove ${table} from SCHEMA and add it to DROPPED_TABLES so existing stores lose it too.`);
	}
}

for (const mod of src.filter((m) => /extends\s+WorkflowEntrypoint\b/.test(m.text))) {
	const source = ts.createSourceFile(mod.path, mod.text, ts.ScriptTarget.Latest, true);
	const seen = new Map();
	const visit = (node) => {
		if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && WORKFLOW_STEP_METHODS.has(node.expression.name.text) && /^step$/.test(node.expression.expression.getText(source))) {
			const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
			const [arg] = node.arguments;
			if (!arg || !(ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg))) {
				fail("workflow-step-name", mod.path, line, `step.${node.expression.name.text} takes a computed name.`, "Name each step with a string literal; a name built from data can change between replays and lose the cached result.");
			} else if (seen.has(arg.text)) {
				fail("workflow-step-name", mod.path, line, `Step name "${arg.text}" is also used at line ${seen.get(arg.text)}.`, "Give every step a unique name; duplicates return the first step's cached result.");
			} else seen.set(arg.text, line);
		}
		ts.forEachChild(node, visit);
	};
	visit(source);
}

// PR previews do not inherit top-level bindings, so previews must declare the same set.
const wrangler = parseJsonc(readFileSync(join(root, "wrangler.jsonc"), "utf8"));
const bindingsOf = (env) => ({
	durable_objects: Object.fromEntries((env.durable_objects?.bindings ?? []).map((b) => [b.name, b.class_name])),
	workflows: Object.fromEntries((env.workflows ?? []).map((w) => [w.binding, w.class_name])),
	ai: env.ai ? { [env.ai.binding]: "ai" } : {},
	ratelimits: Object.fromEntries((env.ratelimits ?? []).map((r) => [r.name, JSON.stringify(r.simple)])),
	vars: env.vars ?? {},
	...Object.fromEntries(["kv_namespaces", "r2_buckets", "d1_databases", "queues", "services"].map((k) => [k, Object.fromEntries((env[k] ?? []).map((b) => [b.binding, k]))])),
});
const top = bindingsOf(wrangler);
const preview = bindingsOf(wrangler.previews ?? {});
for (const kind of Object.keys(top)) {
	const a = JSON.stringify(Object.entries(top[kind]).sort());
	const b = JSON.stringify(Object.entries(preview[kind]).sort());
	if (a !== b) fail("wrangler-parity", "wrangler.jsonc", null, `${kind} differs: top-level ${a}, previews ${b}.`, `Mirror the top-level ${kind} under "previews", then run npm run cf-typegen.`);
}
const limitPeriod = Number(readFileSync(join(root, "src/http/admission.ts"), "utf8").match(/const LIMIT_PERIOD_S = (\d+);/)?.[1]);
for (const r of [...(wrangler.ratelimits ?? []), ...(wrangler.previews?.ratelimits ?? [])]) {
	if (r.simple?.period !== limitPeriod) {
		fail("ratelimit-period", "wrangler.jsonc", null, `Rate limiter ${r.name} counts over ${r.simple?.period} s, but Retry-After says ${limitPeriod} s.`, "Set every ratelimits period to LIMIT_PERIOD_S in src/http/admission.ts, or change that constant to match.");
	}
}
for (const r of wrangler.ratelimits ?? []) {
	if ((wrangler.previews?.ratelimits ?? []).some((p) => p.namespace_id === r.namespace_id)) {
		fail("wrangler-parity", "wrangler.jsonc", null, `Preview rate limiter reuses production namespace_id ${r.namespace_id}.`, "Give each preview rate limiter its own namespace_id so preview traffic never counts against production.");
	}
}
for (const w of wrangler.workflows ?? []) {
	if ((wrangler.previews?.workflows ?? []).some((p) => p.name === w.name)) {
		fail("wrangler-parity", "wrangler.jsonc", null, `Preview workflow reuses the production name ${w.name}.`, "Give the preview workflow its own name so preview runs never share production instances.");
	}
}

for (const file of DOC_FILES) {
	const text = readFileSync(join(root, file), "utf8");
	for (const [, token] of text.matchAll(/`([^`\s]+)`/g)) {
		const path = token.replace(/:\d+$/, "").replace(/[),.]+$/, "");
		const built = BUILD_OUTPUTS.some((out) => path === out || path.startsWith(`${out}/`));
		if (REPO_PATH.test(path) && !built && !existsSync(join(root, path))) {
			fail("doc-stale-path", file, null, `Names ${path}, which does not exist.`, "Update the path to where the code lives now, or delete the reference.");
		}
	}
}
for (const mod of src) {
	for (const [, path] of mod.text.matchAll(/\b(src\/[\w/.-]+\.(?:ts|md|mjs))\b/g)) {
		if (!existsSync(join(root, path))) fail("doc-stale-path", mod.path, null, `Comment names ${path}, which does not exist.`, "Point the comment at the module's current path.");
	}
}
// The console may borrow the pure core (wire types, the actions catalog), never the Worker's shells.
const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));
for (const file of walk(join(root, "web", "src")).filter((f) => /\.(ts|svelte)$/.test(f))) {
	const rel = file.slice(root.length + 1).replaceAll("\\", "/");
	readFileSync(file, "utf8").split(/\r?\n/).forEach((line, idx) => {
		const m = line.match(/^\s*(?:import|export)\b[^"']*from\s+["']((?:\.\.\/)+src\/[^"']+)["']/);
		if (m && !/^(?:\.\.\/)+src\/core\//.test(m[1])) fail("web-boundary", rel, idx + 1, `Console imports ${m[1]}.`, "Import only from src/core/, which is pure; read anything else over /api.");
	});
}

const agents = readFileSync(join(root, "AGENTS.md"), "utf8");
for (const layer of LAYERS) {
	if (!agents.split(/\r?\n/).some((line) => line.startsWith(`| \`${layer.path}\` |`))) fail("doc-index", "AGENTS.md", null, `Does not list ${layer.path}.`, `Add a row for \`${layer.path}\` (${layer.role}) to the domain index.`);
}
for (const entry of readdirSync(join(root, "src"))) {
	if (statSync(join(root, "src", entry)).isDirectory() && !layerOf(`src/${entry}/`)) {
		fail("layer-unknown", `src/${entry}/`, null, "Folder is not a layer.", "Add it to LAYERS in scripts/check-architecture.mjs and to the AGENTS.md index.");
	}
}

function parseJsonc(text) {
	let out = "";
	for (let i = 0; i < text.length; i++) {
		const c = text[i];
		if (c === '"') {
			const end = /"(?:[^"\\]|\\.)*"/y;
			end.lastIndex = i;
			const m = end.exec(text);
			out += m[0];
			i += m[0].length - 1;
		} else if (c === "/" && text[i + 1] === "/") {
			while (i < text.length && text[i] !== "\n") i++;
			out += "\n";
		} else if (c === "/" && text[i + 1] === "*") {
			i = text.indexOf("*/", i + 2) + 1;
		} else out += c;
	}
	return JSON.parse(out.replace(/,(\s*[}\]])/g, "$1"));
}

if (violations.length > 0) {
	console.error(`Architecture check failed (${violations.length} violation${violations.length === 1 ? "" : "s"}):\n`);
	console.error(violations.join("\n\n"));
	process.exit(1);
}
