// Prints a compact symbol and RPC entry-point map of src/**/*.ts.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));

function walkTs(dir) {
	const out = [];
	for (const entry of readdirSync(dir).sort()) {
		const full = join(dir, entry);
		const st = statSync(full);
		if (st.isDirectory()) {
			out.push(...walkTs(full));
		} else if (entry.endsWith(".ts") && !entry.endsWith(".d.ts")) {
			out.push(full);
		}
	}
	return out;
}

const files = walkTs(join(root, "src"));
const linesOut = ["# Repository Map (src/)", ""];

for (const full of files) {
	const rel = relative(root, full).replaceAll("\\", "/");
	const text = readFileSync(full, "utf8");
	const lines = text.split(/\r?\n/);
	const symbols = [];
	const routes = new Set();

	let inExportedClass = false;
	let braceDepth = 0;

	for (const line of lines) {
		for (const match of line.matchAll(/["'](\/api\/[a-zA-Z0-9/_-]+)["']/g)) {
			routes.add(match[1]);
		}

		const exp = line.match(/^export\s+(async\s+)?(function|class|interface|type|const)\s+([A-Za-z0-9_]+)(.*)$/);
		if (exp) {
			const [, , kind, name, rest] = exp;
			if (kind === "class") {
				symbols.push(`class ${name}`);
				inExportedClass = true;
				braceDepth = (line.match(/\{/g)?.length ?? 0) - (line.match(/\}/g)?.length ?? 0);
			} else if (kind === "function") {
				const sig = rest.replace(/\s*\{.*$/, "").trim();
				symbols.push(`fn ${name}${sig}`);
			} else {
				symbols.push(`${kind} ${name}`);
			}
			continue;
		}

		if (inExportedClass) {
			if (braceDepth === 1) {
				const method = line.match(/^\t(async\s+|static\s+)?([a-zA-Z0-9_]+)\s*\(([^)]*)\)(?:\s*:\s*([^{]+))?\s*\{/);
				if (method && method[2] !== "constructor" && !line.includes("private ")) {
					const [, mod, name, params, ret] = method;
					const retPart = ret ? `: ${ret.trim()}` : "";
					symbols.push(`  .${mod ? mod.trim() + " " : ""}${name}(${params.trim()})${retPart}`);
				}
			}
			braceDepth += (line.match(/\{/g)?.length ?? 0) - (line.match(/\}/g)?.length ?? 0);
			if (braceDepth <= 0) {
				inExportedClass = false;
			}
		}
	}

	linesOut.push(`${rel} (${lines.length}L)${routes.size > 0 ? ` routes: ${[...routes].join(", ")}` : ""}`);
	for (const sym of symbols) {
		linesOut.push(`  ${sym}`);
	}
}

console.log(linesOut.join("\n"));
