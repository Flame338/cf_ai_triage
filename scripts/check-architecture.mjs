// Architectural fitness functions for cf_ai_triage.
// Exits 0 silently on pass; prints remediation-bearing diagnostics on failure.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const ALLOWED_ROOT_JSON = new Set(["package.json", "package-lock.json", "tsconfig.json", "tsconfig.test.json"]);
const MAX_MODULE_LINES = 350;
const SIZE_EXEMPT = new Set(["src/seed.ts", "src/luxcore/index.ts"]);

const violations = [];

function fail(rule, file, line, message, fix) {
	const loc = line ? `${file}:${line}` : file;
	violations.push(`[${rule}] ${loc} ${message}\n  Fix: ${fix}`);
}

function walkTs(dir) {
	const files = [];
	for (const entry of readdirSync(dir)) {
		const full = join(dir, entry);
		const st = statSync(full);
		if (st.isDirectory()) {
			files.push(...walkTs(full));
		} else if (entry.endsWith(".ts") && !entry.endsWith(".d.ts")) {
			files.push(full);
		}
	}
	return files;
}

// 1. Root hygiene: no stray JSON dumps (context rot).
for (const entry of readdirSync(root)) {
	if (entry.endsWith(".json") && !ALLOWED_ROOT_JSON.has(entry)) {
		fail(
			"no-stray-root-json",
			entry,
			null,
			"Stray JSON file in repo root.",
			`Delete ${entry} or move fixtures into test/fixtures/ so agent searches do not ingest raw dumps.`,
		);
	}
}

// 2. Worker source invariants in src/**/*.ts.
for (const full of walkTs(join(root, "src"))) {
	const rel = relative(root, full).replaceAll("\\", "/");
	const content = readFileSync(full, "utf8");
	const lines = content.split(/\r?\n/);

	if (!SIZE_EXEMPT.has(rel) && lines.length > MAX_MODULE_LINES) {
		fail(
			"module-size",
			rel,
			lines.length,
			`Exceeds ${MAX_MODULE_LINES} lines (${lines.length}).`,
			`Split ${rel} into feature-local modules under src/ to preserve locality of behaviour.`,
		);
	}

	const withoutBlockComments = content.replace(/\/\*[\s\S]*?\*\//g, (match) => match.replace(/[^\r\n]/g, " "));
	const codeLines = withoutBlockComments.split(/\r?\n/);

	codeLines.forEach((line, idx) => {
		const n = idx + 1;
		// No Node.js built-ins in Worker sources.
		if (/\bfrom\s+["']node:/.test(line) || /\brequire\s*\(/.test(line)) {
			fail(
				"workers-only-imports",
				rel,
				n,
				"Node.js import in Worker source.",
				"Use Web Standard APIs in src/ or move Node-only tooling to scripts/.",
			);
		}

		// Generated LuxCore glue stays behind src/luxcore/index.ts.
		if (!rel.startsWith("src/luxcore/") && /luxcore\.(mjs|wasm)/.test(line)) {
			fail(
				"luxcore-boundary",
				rel,
				n,
				"Direct import of generated LuxCore artifact.",
				'Import from "./luxcore" instead of referencing luxcore.mjs or luxcore.wasm directly.',
			);
		}

		// Parse, don't validate: forbid `as` type assertions (except `as const` and SQL `AS`).
		const stripped = line.replace(/\/\/.*$/, "").replace(/`[^`]*`/g, "").replace(/"[^"]*"/g, "").replace(/'[^']*'/g, "");
		if (/\bas\s+(?!const\b)[A-Za-z_{\[]/.test(stripped)) {
			fail(
				"no-type-assertions",
				rel,
				n,
				"Type assertion (`as`) bypasses boundary parsing.",
				"Parse and narrow the value with a type guard or explicit initializer instead of casting with `as`.",
			);
		}
	});
}

if (violations.length > 0) {
	console.error(`Architecture check failed (${violations.length} violation${violations.length === 1 ? "" : "s"}):\n`);
	console.error(violations.join("\n\n"));
	process.exit(1);
}
