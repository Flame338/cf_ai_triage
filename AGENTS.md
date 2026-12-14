# cf_ai_triage

Cloudflare Workers incident triage app backed by a SQLite Durable Object, LuxCore (WebAssembly full-text search), and Workers AI.

## Commands

| Command | Purpose |
|---------|---------|
| `npm run check` | The single gate: typecheck, architecture fitness, `svelte-check` and a build of `web/`, unit tests on Node, then workers tests on `workerd`. Quiet on pass. Run before every commit. |
| `npm run test:unit` | Pure-core tests on Node, under a second. Use while editing `src/core/`. |
| `npm run repomap` | Overview of every module and its exports in 60 lines or fewer. `npm run repomap -- <path>` prints full signatures for one folder or file. |
| `npm run cf-typegen` | Regenerate `worker-configuration.d.ts` after changing bindings in `wrangler.jsonc`. |
| `npm run dev` | Local Wrangler dev server; builds the console first. |
| `npm run dev:web` | Vite dev server for `web/` with hot reload, proxying `/api` to `npm run dev` on 8787. |
| `npm run build:web` | Build the console into `web/build` (Wrangler runs this before `dev` and `deploy`). |
| `npm run deploy` | Deploy by hand. Workers Builds deploys each push to `main`; `.github/workflows/ci.yml` runs `npm run check` on every PR and push. |

## Domain index

Imports point down this table. `scripts/layers.mjs` holds the rule and `npm run check` enforces it.

| Layer | Role | May import |
|-------|------|------------|
| `src/core/` | Functional Core: actions catalog, approval policy, chaos generators, diagnosis prompt and retry, chat query rewriting, chat approval commands, RAG prompt and citation check, log templates, postmortem builder, seed corpus, boundary parsers, console wire types, and the `RemediationTarget` port (`src/core/effects.ts`). Pure, runs on Node. | nothing outside itself |
| `src/luxcore/` | Memory-safe wrapper over the LuxCore WASM build. | nothing outside itself |
| `src/store/` | SQLite DDL and migrations (`schema.ts`), and row queries for documents, health and incidents, the audit trail, and chat history. | `src/core/` |
| `src/remediation/` | `RemediationWorkflow`, its SQLite shells (the approval guard and the Known Error Database, KEDB), and `src/remediation/target.ts`, which builds the `RemediationTarget` a run collects telemetry from and applies effects to. | `src/core/`, `src/store/` |
| `src/triage/` | `MyDurableObject` (RPC surface) and what it delegates to: the WebSocket `ConsoleHub`, the failure `simulator`, chat context assembly, and the LuxCore `SearchIndex` it rebuilds from SQLite. | everything above |
| `src/http/` | Handlers the router shares: run lookups, approvals, chat commands and the `POST /api/chat/stream` AI SDK UI message stream. | `src/core/`, `src/triage/`, `src/remediation/` |
| `src/index.ts` | HTTP router and the Worker's export surface. | `src/core/`, `src/http/`, `src/triage/`, `src/remediation/` |
| `web/` | SvelteKit single-page console (Svelte 5, Tailwind v4, `@ai-sdk/svelte`), built to `web/build` and served by the Worker as static assets. Routes `/`, `/kedb`, `/search`, `/chat` share the shell in `web/src/routes/+layout.svelte` and the live store in `web/src/lib/live.svelte.ts`. Own `package.json`; imports use `#lib/…` with file extensions. | `src/core/` |
| `test/unit/` | Node tests of `src/core/` only. | |
| `test/workers/` | `workerd` tests of the Durable Object, the Workflow and HTTP routes. | |

## Deeper docs (load only when needed)

- KEDB fingerprints and the verify loop: `docs/kedb.md`
- Workers Free plan CPU and memory measurements: `docs/free-plan-fit.md`
- LuxCore WASM build flags and sizes: `src/luxcore/README.md`
- Prompt history and commit trailers: `CLAUDE.md`
- Current Workers, Durable Objects and Workers AI APIs: https://developers.cloudflare.com/workers/ (read before changing bindings, migrations or AI calls)

## Enforced invariants

`scripts/check-architecture.mjs` fails with a fix for each of these:

- Layer direction as above. Only `src/triage/` and `src/remediation/` import `cloudflare:*`. `src/core/` never names `SqlStorage`, storage, workflow or `Env` handles.
- `src/` is Workers-only: no `node:` imports, no `as` casts except `as const` (parse in `src/core/boundaries.ts`), and LuxCore's generated files stay behind `src/luxcore/`.
- `test/unit/` imports only `vitest` and `src/core/`.
- `web/` imports nothing from `src/` outside `src/core/`.
- No dead exports, and no table that nothing queries. Retire a table through `DROPPED_TABLES` in `src/store/schema.ts`.
- Workflow step names are unique string literals, registered in `scripts/ratchets.mjs`; a registered step may not disappear, since a rename re-runs it in in-flight instances.
- Only the simulator's modules name scenarios or the post-action builders, and only `src/remediation/target.ts` calls `collectTelemetry` or `emitPostAction` on the Durable Object. Everything else goes through `RemediationTarget`.
- Modules over 250 lines carry a line budget in `scripts/ratchets.mjs` that only goes down.
- `wrangler.jsonc` previews declare the same bindings and vars as the top level, under their own workflow name.
- Every repo path named in these docs or in `src/` comments exists, and this index lists every layer.
