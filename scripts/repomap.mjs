// Token-budgeted repository map.
//   npm run repomap               compact overview: one line per module, at most OVERVIEW_BUDGET lines
//   npm run repomap -- src/triage full signatures of every export under a path, multi-line signatures joined
import { LAYERS } from "./layers.mjs";
import { parseTree } from "./ts-surface.mjs";

const OVERVIEW_BUDGET = 60;
const LINE_WIDTH = 160;

const modules = parseTree("src");
const target = process.argv[2]?.replaceAll("\\", "/").replace(/^\.\//, "");

const clip = (text) => (text.length > LINE_WIDTH ? `${text.slice(0, LINE_WIDTH - 1)}…` : text);
const routes = [...new Set(modules.flatMap((m) => [...m.text.matchAll(/["'](\/api\/[\w/:-]*)["']/g)].map((r) => r[1])))].sort();

function overview() {
	const out = ["# Repository map (src/). Drill down: npm run repomap -- <path>"];
	for (const layer of LAYERS) {
		const inLayer = modules.filter((m) => m.path === layer.path || m.path.startsWith(layer.path));
		out.push(`${layer.path}  ${layer.role}${layer.may.length ? `  (imports ${layer.may.join(" ")})` : ""}`);
		for (const m of inLayer) {
			const names = m.exports.map((e) => e.name).join(" ");
			out.push(clip(`  ${m.path.slice(layer.path.endsWith("/") ? layer.path.length : 4)} ${m.lines}L  ${names}`));
		}
	}
	out.push(clip(`routes: ${routes.join(" ")}`));
	if (out.length > OVERVIEW_BUDGET) {
		// Over budget: one line per layer instead of one per module.
		return [out[0], ...LAYERS.map((l) => clip(`${l.path}  ${modules.filter((m) => m.path.startsWith(l.path) || m.path === l.path).map((m) => m.path.split("/").pop()).join(" ")}`)), out.at(-1)];
	}
	return out;
}

function drilldown(prefix) {
	const picked = modules.filter((m) => m.path === prefix || m.path.startsWith(prefix.endsWith("/") || prefix.endsWith(".ts") ? prefix : `${prefix}/`));
	if (picked.length === 0) {
		console.error(`repomap: no TypeScript modules under ${prefix}`);
		process.exit(1);
	}
	const out = [];
	for (const m of picked) {
		const deps = [...new Set(m.imports.map((i) => i.path))].join(" ");
		out.push(`${m.path} (${m.lines}L)${deps ? `  imports ${deps}` : ""}`);
		for (const e of m.exports) {
			if (typeof e.signature === "string") {
				out.push(`  ${m.path}:${e.line}  ${e.signature}`);
			} else {
				out.push(`  ${m.path}:${e.line}  ${e.signature.head}`);
				for (const member of e.signature.members) out.push(`    ${member}`);
			}
		}
	}
	return out;
}

console.log((target ? drilldown(target) : overview()).join("\n"));
