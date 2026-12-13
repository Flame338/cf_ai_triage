# cf_ai_triage

Cloudflare Workers incident triage app backed by a SQLite Durable Object, LuxCore (WebAssembly full-text search), and Workers AI.

## Commands

| Command | Purpose |
|---------|---------|
| `npm run check` | The single gate: typecheck, architecture fitness, unit tests on Node, then workers tests on `workerd`. Quiet on pass. Run before every commit. |
| `npm run test:unit` | Pure-core tests on Node, under a second. Use while editing `src/core/`. |
| `npm run repomap` | Overview of every module and its exports in 60 lines or fewer. `npm run repomap -- <path>` prints full signatures for one folder or file. |
| `npm run cf-typegen` | Regenerate `worker-configuration.d.ts` after changing bindings in `wrangler.jsonc`. |
| `npm run dev` | Local Wrangler dev server. |
| `npm run deploy` | Deploy by hand. Workers Builds deploys each push to `main`; `.github/workflows/ci.yml` runs `npm run check` on every PR and push. |

## Domain index

Imports point down this table. `scripts/layers.mjs` holds the rule and `npm run check` enforces it.

| Layer | Role | May import |
|-------|------|------------|
| `src/core/` | Functional Core: actions catalog, approval policy, chaos generators, diagnosis prompt and retry, chat query rewriting, chat approval commands, RAG prompt and citation check, log templates, postmortem builder, seed corpus, boundary parsers, console wire types. Pure, runs on Node. | nothing outside itself |
| `src/luxcore/` | Memory-safe wrapper over the LuxCore WASM build. | nothing outside itself |
| `src/store/` | SQLite DDL and migrations (`schema.ts`), and row queries for documents, health and incidents, the audit trail, and chat history. | `src/core/` |
| `src/remediation/` | `RemediationWorkflow` and its SQLite shells: the approval guard and the Known Error Database (KEDB). | `src/core/`, `src/store/` |
| `src/triage/` | `MyDurableObject` (RPC surface, hibernatable WebSockets) and the LuxCore `SearchIndex` it rebuilds from SQLite. | everything above |
| `src/index.ts` | HTTP router and the Worker's export surface. | `src/core/`, `src/triage/`, `src/remediation/` |
| `public/index.html` | Single-screen console. | |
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
- No dead exports, and no table that nothing queries. Retire a table through `DROPPED_TABLES` in `src/store/schema.ts`.
- Workflow step names are unique string literals.
- `wrangler.jsonc` previews declare the same bindings and vars as the top level, under their own workflow name.
- Every repo path named in these docs or in `src/` comments exists, and this index lists every layer.
