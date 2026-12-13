// The modular monolith's layers, read by check-architecture.mjs (dependency direction) and repomap.mjs (overview).
/**
 * Dependency direction. A module may import from its own folder and from the folders listed for it, nothing else.
 * `runtime` marks the layers that may import `cloudflare:*` modules.
 */
export const LAYERS = [
	{ path: "src/core/", may: [], runtime: false, role: "Functional Core: pure domain logic and types" },
	{ path: "src/luxcore/", may: [], runtime: false, role: "LuxCore WASM wrapper" },
	{ path: "src/store/", may: ["src/core/"], runtime: false, role: "SQLite DDL, migrations and row queries" },
	{ path: "src/remediation/", may: ["src/core/", "src/store/"], runtime: true, role: "Workflow, approval guard and KEDB shells" },
	{ path: "src/triage/", may: ["src/core/", "src/store/", "src/luxcore/", "src/remediation/"], runtime: true, role: "Durable Object and search index" },
	{ path: "src/index.ts", may: ["src/core/", "src/triage/", "src/remediation/"], runtime: false, role: "HTTP router and export surface" },
];
