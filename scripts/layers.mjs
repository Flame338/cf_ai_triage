export const LAYERS = [
	{ path: "src/core/", mayImport: [], mayImportCloudflare: false, role: "Functional Core: pure domain logic and types" },
	{ path: "src/luxcore/", mayImport: [], mayImportCloudflare: false, role: "LuxCore WASM wrapper" },
	{ path: "src/store/", mayImport: ["src/core/"], mayImportCloudflare: false, role: "SQLite DDL, migrations and row queries" },
	{ path: "src/remediation/", mayImport: ["src/core/", "src/store/"], mayImportCloudflare: true, role: "Workflow, approval guard and KEDB shells" },
	{ path: "src/triage/", mayImport: ["src/core/", "src/store/", "src/luxcore/", "src/remediation/"], mayImportCloudflare: true, role: "Durable Object and search index" },
	{ path: "src/http/", mayImport: ["src/core/", "src/triage/", "src/remediation/"], mayImportCloudflare: false, role: "HTTP handlers shared by the router: run lookups, chat commands and the chat stream" },
	{ path: "src/index.ts", mayImport: ["src/core/", "src/http/", "src/triage/", "src/remediation/"], mayImportCloudflare: false, role: "HTTP router and export surface" },
];
