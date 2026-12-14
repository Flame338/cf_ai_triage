# cf_ai_triage

Cloudflare Workers incident triage app backed by a SQLite Durable Object, LuxCore (WebAssembly full-text search), and Workers AI. Each visitor works in their own sandbox (`sandbox:<sid>`, named by a signed cookie); the threat model is under "Visitor sandboxes and abuse limits" in README.md.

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
| `src/core/` | Functional Core: actions catalog, approval policy, chaos generators, diagnosis prompt and retry, chat query rewriting, chat approval commands, RAG prompt and citation check, log templates, postmortem builder, seed corpus, boundary parsers, console wire types, AI budget arithmetic, sandbox lease timing. Pure, runs on Node. | nothing outside itself |
| `src/luxcore/` | Memory-safe wrapper over the LuxCore WASM build. | nothing outside itself |
| `src/store/` | SQLite DDL and migrations (`schema.ts`), and row queries for documents, health and incidents, the audit trail, chat history, sandbox run ownership and the AI budget. | `src/core/` |
| `src/remediation/` | `RemediationWorkflow` and its SQLite shells: the approval guard and the Known Error Database (KEDB). | `src/core/`, `src/store/` |
| `src/triage/` | `MyDurableObject`, one per visitor sandbox (RPC surface, hibernatable WebSockets, 24-hour lease alarm), the LuxCore `SearchIndex` it rebuilds from SQLite, and the global `AiBudget` counter. | everything above |
| `src/http/` | Handlers the router shares: the signed `__Host-triage_sid` session, rate limits and the AI budget check (`admission.ts`), run lookups that check sandbox ownership, approvals, chat commands and the `POST /api/chat/stream` AI SDK UI message stream. | `src/core/`, `src/triage/`, `src/remediation/` |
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
- Workflow step names are unique string literals.
- `wrangler.jsonc` previews declare the same bindings and vars as the top level, under their own workflow name.
- Every repo path named in these docs or in `src/` comments exists, and this index lists every layer.
