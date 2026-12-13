// Parses the TypeScript sources once with the compiler API and returns what each module exports and imports.
// Shared by repomap.mjs (signatures) and check-architecture.mjs (dependency direction, dead exports).
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

export const root = resolve(fileURLToPath(new URL("..", import.meta.url)));

export function rel(full) {
	return relative(root, full).replaceAll("\\", "/");
}

export function walkTs(dir) {
	const out = [];
	for (const entry of readdirSync(dir).sort()) {
		const full = join(dir, entry);
		if (statSync(full).isDirectory()) out.push(...walkTs(full));
		else if (entry.endsWith(".ts") && !entry.endsWith(".d.ts")) out.push(full);
	}
	return out;
}

/** Resolves a relative import to a repo path such as "src/core/seed.ts"; bare and "cloudflare:" specifiers stay as written. */
function resolveSpecifier(fromRel, spec) {
	if (!spec.startsWith(".")) return spec;
	const base = rel(resolve(root, dirname(fromRel), spec));
	for (const candidate of [`${base}.ts`, `${base}/index.ts`, base]) {
		try {
			if (statSync(join(root, candidate)).isFile()) return candidate;
		} catch {}
	}
	return base;
}

function oneLine(text) {
	return text.replace(/\s+/g, " ").replace(/\(\s/g, "(").replace(/,\s*\)/g, ")").replace(/\s\)/g, ")").trim();
}

function signatureOf(node, source) {
	const head = (n) => oneLine(source.text.slice(n.getStart(source), n.body ? n.body.getStart(source) : n.end).replace(/[{;]\s*$/, ""));
	if (ts.isFunctionDeclaration(node)) return head(node).replace(/^export\s+/, "");
	if (ts.isClassDeclaration(node)) {
		const members = [];
		for (const m of node.members) {
			const isPrivate = m.modifiers?.some((mod) => mod.kind === ts.SyntaxKind.PrivateKeyword);
			if (isPrivate || !ts.isMethodDeclaration(m) || !m.name) continue;
			const sig = head(m).replace(/^(public\s+)?(async\s+)?/, "");
			members.push(sig.startsWith("static ") ? `static .${sig.replace(/^static\s+(async\s+)?/, "")}` : `.${sig}`);
		}
		return { head: `class ${node.name?.text ?? "default"}`, members };
	}
	const kind = ts.isInterfaceDeclaration(node) ? "interface" : ts.isTypeAliasDeclaration(node) ? "type" : ts.isEnumDeclaration(node) ? "enum" : "const";
	return `${kind} ${node.name?.text ?? ""}`;
}

/** One entry per source file: its exports (name, line, signature) and imports (resolved path, imported names). */
export function parseModule(full) {
	const path = rel(full);
	const text = readFileSync(full, "utf8");
	const source = ts.createSourceFile(full, text, ts.ScriptTarget.Latest, true);
	const exports = [];
	const imports = [];
	const lineOf = (node) => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;

	for (const node of source.statements) {
		if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
			const names = [];
			const clause = ts.isImportDeclaration(node) ? node.importClause : null;
			if (clause?.name) names.push("default");
			const bindings = clause?.namedBindings ?? (ts.isExportDeclaration(node) ? node.exportClause : undefined);
			if (bindings && ts.isNamespaceImport(bindings)) names.push("*");
			if (bindings && (ts.isNamedImports(bindings) || ts.isNamedExports(bindings))) {
				for (const el of bindings.elements) names.push((el.propertyName ?? el.name).text);
			}
			if (ts.isExportDeclaration(node) && !node.exportClause) names.push("*");
			imports.push({ spec: node.moduleSpecifier.text, path: resolveSpecifier(path, node.moduleSpecifier.text), names, line: lineOf(node) });
			continue;
		}
		if (ts.isExportDeclaration(node) && node.exportClause && ts.isNamedExports(node.exportClause)) {
			for (const el of node.exportClause.elements) exports.push({ name: el.name.text, line: lineOf(node), signature: `re-export ${el.name.text}` });
			continue;
		}
		if (ts.isExportAssignment(node)) {
			exports.push({ name: "default", line: lineOf(node), signature: "export default" });
			continue;
		}
		const exported = ts.canHaveModifiers(node) && ts.getModifiers(node)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
		if (!exported) continue;
		if (ts.isVariableStatement(node)) {
			for (const decl of node.declarationList.declarations) {
				if (ts.isIdentifier(decl.name)) exports.push({ name: decl.name.text, line: lineOf(node), signature: `const ${decl.name.text}` });
			}
		} else if ("name" in node && node.name) {
			exports.push({ name: node.name.text, line: lineOf(node), signature: signatureOf(node, source) });
		}
	}
	return { path, lines: text.split(/\r?\n/).length, text, exports, imports };
}

export function parseTree(dir) {
	return walkTs(join(root, dir)).map(parseModule);
}
