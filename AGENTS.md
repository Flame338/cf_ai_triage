# cf_ai_triage

Cloudflare Workers incident triage app backed by a SQLite Durable Object, LuxCore (WebAssembly full-text search), and Workers AI.

## Commands

| Command | Purpose |
|---------|---------|
| `npm run check` | The single gate: typecheck, architecture fitness, `svelte-check` and a build of `web/`, unit tests on Node, then workers tests on `workerd`. Quiet on pass. Run before every commit. |
| `npm run test:e2e` | Drive the built console in Chrome through break, remediate, verify, the KEDB fast path, the kill switch, live traffic with auto-triage, reset, search and chat (`web/e2e/`). Starts its own `wrangler dev --local` on 8797 with fresh state and a Workers AI stub (`web/e2e/ai-stub.mjs`). Run after changing `web/` or anything the console shows; on failure read `web/e2e/.results/` (screenshot, page snapshot, trace). Separate CI job. |
| `npm run test:unit` | Pure-core tests on Node, under a second. Use while editing `src/core/`. |
| `npm run eval` | Run the offline KEDB & diagnosis evaluation matrix (`--json`, `--out`, or opt-in `--live`). |
| `npm run repomap` | Overview of every module and its exports in 60 lines or fewer. `npm run repomap -- <path>` prints full signatures for one folder or file. |
| `npm run cf-typegen` | Regenerate `worker-configuration.d.ts` (plus `target/` and `upstream/`) after changing bindings in any `wrangler.jsonc`. Triage's types include the target's RPC surface through `TARGET`, and `target/` includes `upstream/` through `DISCOUNTS`. |
| `npm run dev` | Local Wrangler dev server; builds the console first. |
| `npm run dev:web` | Vite dev server for `web/` with hot reload, proxying `/api` to `npm run dev` on 8787. |
| `npm run build:web` | Build the console into `web/build` (Wrangler runs this before `dev` and `deploy`). |
| `npm run deploy:upstream` | Deploy the upstream discounts API in `upstream/`. It must exist before `target/` deploys, because `target/` binds to it. |
| `npm run deploy:target` | Deploy the checkout API in `target/`. It must exist before Triage deploys, because Triage binds to it. |
| `npm run deploy` | Deploy by hand. Workers Builds deploys each push to `main`; `.github/workflows/ci.yml` runs `npm run check` on every PR and push. |

## Domain index

Imports point down this table; `scripts/layers.mjs` says which layer may import which.

| Layer | Role |
|-------|------|
| `src/core/` | Functional Core: actions catalog, approval policy, the fast-path fallback plan (`fallback.ts`), chaos generators, diagnosis prompt and retry, chat query rewriting, chat approval commands, RAG prompt and citation check, snippet highlight terms, log templates, postmortem builder, seed corpus, boundary parsers, the SLO burn rate and auto-triage decision (`src/core/slo.ts`), console wire types, and the `RemediationTarget` port (`src/core/effects.ts`). Pure, runs on Node. |
| `src/luxcore/` | Memory-safe wrapper over the LuxCore WASM build. |
| `src/store/` | SQLite DDL and migrations (`schema.ts`), and row queries for documents, health and incidents, the audit trail (including which sandbox owns which run), and chat history. |
| `src/remediation/` | `RemediationWorkflow`, its per-attempt types and step configs (`attempt.ts`), its SQLite shells (the approval guard, the Known Error Database, KEDB, and the fast-path fallback records in `fallback.ts`), and `src/remediation/target.ts`, which builds the `RemediationTarget` (break, reset, collect telemetry, perform, compensate, observe) for the simulator and for the checkout API. The router breaks and resets through it; a break opens the incident first and deploys after. |
| `src/triage/` | `MyDurableObject`, one per visitor sandbox (RPC surface), and what it delegates to: sandbox lifecycle, broadcast and chat context (`src/triage/sandbox.ts`), the failure simulator (`src/triage/simulator.ts`), the one incident-opening routine (`src/triage/incident.ts`), the auto-triage toggle and per-incident claim (`src/triage/auto-triage.ts`), and the LuxCore `SearchIndex` it rebuilds from SQLite. |
| `src/http/` | Handlers the router shares: the Runs module in `runs.ts` (start, ownership, view, list, approve, waiting runs), chat commands, the live traffic tick that probes, evaluates the SLO and may auto-start a run (`traffic.ts`), and the `POST /api/chat/stream` AI SDK UI message stream (`chat-stream.ts`). |
| `src/index.ts` | HTTP router and the Worker's export surface. |
| `web/` | SvelteKit single-page console (Svelte 5, Tailwind v4, `@ai-sdk/svelte`, and UI SDK `@ui-sdk/svelte` (beta) for headless controls), built to `web/build` and served by the Worker as static assets. Routes `/`, `/kedb`, `/search`, `/chat` share the shell in `web/src/routes/+layout.svelte` and the live store in `web/src/lib/live.svelte.ts`. Own `package.json`; imports use `#lib/…` with file extensions. |
| `test/unit/` | Node tests of `src/core/` only. |
| `test/workers/` | `workerd` tests of the Durable Object, the Workflow and HTTP routes. The checkout API from `target/` runs beside Triage there, built by `test/build-target.mjs`. |
| `target/` | `cf-ai-triage-target`, the checkout API Triage really fixes: its own `wrangler.jsonc`, reached through Triage's `TARGET` service binding (the `handle` and `runBurst` RPCs), calling `upstream/` through `DISCOUNTS`, and reachable from the public only on per-sandbox capability URLs `GET /p/<token>/price`. Imports only `src/core/` (its wire contract is `src/core/target-api.ts`). Tests in `target/test/`. Deploy after `upstream/` and before Triage. |
| `upstream/` | `cf-ai-triage-discounts`, the upstream discounts Worker called by `target/` over its `DISCOUNTS` service binding: per-sandbox `DiscountsObject` SQLite DO with monotonic fencing. Imports only `src/core/`. Tests in `upstream/test/`. Deploy first. |

## Deeper docs (load only when needed)

- KEDB fingerprints and the verify loop: `docs/kedb.md`
- Statecharts of the KEDB lifecycle, the fast-path fallback within one run, and the console's live connection: `docs/statecharts/` (TLA+ models; redraw with `/statechart`)
- Workers Free plan CPU and memory measurements: `docs/free-plan-fit.md`
- LuxCore WASM build flags and sizes: `src/luxcore/README.md`
- Visitor sandboxes, rate limits and the AI budget (threat model): "Visitor sandboxes and abuse limits" in README.md
- Prompt history and commit trailers: `CLAUDE.md`
- Current Workers, Durable Objects and Workers AI APIs: https://developers.cloudflare.com/workers/ (read before changing bindings, migrations or AI calls)
