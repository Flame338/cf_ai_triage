# cf_ai_triage

Cloudflare Workers incident triage app backed by a SQLite Durable Object, LuxCore (WebAssembly full-text search), and Workers AI.

## Commands

| Command | Purpose |
|---------|---------|
| `npm run check` | Single verification gate (Workers + test typecheck, architecture fitness, local `workerd` tests). Run before every commit. |
| `npm run repomap` | Print live exported symbols, DO RPC methods, and HTTP routes across `src/`. |
| `npm run cf-typegen` | Regenerate `worker-configuration.d.ts` after changing bindings in `wrangler.jsonc`. |
| `npm run dev` | Local Wrangler dev server (`Local Explorer` at `/cdn-cgi/local/explorer/api/...`). |
| `npm run deploy` | Deploy to Cloudflare Workers by hand. Workers Builds (Cloudflare's Git integration) deploys each push to `main`; GitHub Actions (`.github/workflows/ci.yml`) runs `npm run check` on every PR and push. |

## Codebase Map

| Path | Role |
|------|------|
| `src/index.ts` | Thin HTTP router (`/api/search`, `/api/debug/stats`, `/api/state`, `/api/chaos/:type`, `/api/reset`, `/api/ws`, `GET`/`POST /api/kill-switch`, `POST /api/remediations` (optional `{scenario}`), `GET /api/remediations/:id` with its guard checks, `GET`/`DELETE /api/known-errors`, `DELETE /api/postmortems/:id` (generated `pm-learned-*` only), `POST /api/remediations/:id/approval`) and DO and Workflow export surface. |
| `src/triage-do.ts` | `MyDurableObject` RPC surface (`upsertDocument`, `search`, `collectTelemetry`, `lookupKnownError`, `decideApproval`, `recordApproval`, `applyRemediation`, `emitPostAction`, `verifyHealing`, `knownErrors`, `forgetKnownErrors`, `forgetPostmortem`, `guardChecks`, `killSwitch`, `setKillSwitch`, `debugStats`, `chaos`, `reset`, `state`), LuxCore hydration and in-place rebuild, hibernatable WebSockets. |
| `src/console.ts` | Wire types the Durable Object hands to the router and the console (`SearchHit`, `DebugStats`, `ConsoleState`, `ConsoleEvent`, `ChaosResult`). |
| `src/chaos.ts` | Health statuses, verdicts, and the PCG32 generators: chaos bursts (30 `chaos-` log lines per press, newest 200 kept) and post-action lines per scenario (`heals`, `persists`, `silent`). |
| `src/workflow.ts` | `RemediationWorkflow`: `collect-telemetry`, `kedb-lookup` (a hit skips the next two), `luxcore-search`, `llama-diagnose` (falls back to `needs_human` if Workers AI stays down), `decide-approval`, `await-approval` (`waitForEvent`; timeout means no action), `record-approval`, `apply-remediation`, `emit-post-action`, `stabilize` (`step.sleep`, `VERIFY_STABILIZATION_SECONDS`), `verify-healing`. |
| `src/policy.ts` | Pure `decideApproval(action, context)`: preconditions deny, irreversible or service-wide actions and the kill switch require approval, else auto. Never reads model confidence. |
| `src/guard.ts` | SQLite shell around the policy: live context, guard_checks writes per phase, the TOCTOU re-check (`checkApply`), and the idempotent apply that moves health to HEALING. |
| `src/templates.ts` | Pure log-template normalizer (`templateOf`, `templateSet`) and template-set matching (`overlap`, `matchTemplates`: Jaccard and containment over `MATCH_THRESHOLD`, unique top match). |
| `src/kedb.ts` | SQLite shell around the KEDB: `lookupNow` (writes the `kedb` phase), `verifyNow` (three-valued verdict, health and incident transitions, retain or demote and write the postmortem once per run), and the `known_errors` and `verifications` queries. |
| `src/learn.ts` | Pure generated-postmortem builder; `verify-healing` writes one per verified fix and LuxCore indexes it. |
| `src/remediation.ts` | Telemetry summary, search query, diagnosis prompt and JSON schema, and `diagnose()`: validate, retry once with the error, else propose no action and ask a human. |
| `src/actions.ts` | Catalog of remediation `actionId`s the model may propose, each with fixed `reversible` and `scope`. |
| `src/schema.ts` | SQLite DDL and column migrations (`documents`, `incidents`, `messages`, `guard_checks`, `remediations`, `known_errors`, `known_error_templates`, `verifications`, one-row `health` and `controls`) and typed SQLite row queries. |
| `src/boundaries.ts` | Pure boundary parsers for HTTP params, SQLite enums, and Workers AI JSON responses (`decodeDiagnosis`). |
| `src/seed.ts` | Deterministic PCG32 seed corpus (8 runbooks, 20 postmortems, 250 logs). |
| `src/luxcore/index.ts` | TypeScript memory-safe wrapper over LuxCore WASM (`luxcore.mjs`/`luxcore.wasm` stay behind this boundary). |
| `public/index.html` | Single-screen console: chaos buttons, Reset Demo, health badge, live log tail over `/api/ws`. |
| `test/` | Local `workerd` tests (`@cloudflare/vitest-plugin`) including Durable Object eviction and re-hydration. |

## Deeper Docs (Load Only When Needed)

- LuxCore WASM build flags and sizes: `src/luxcore/README.md`
- Workers Free plan CPU and memory measurements: `docs/free-plan-fit.md`
- KEDB fingerprints, why exact hashing drifts, and the verify loop: `docs/kedb.md`
- Prompt history logging and commit trailers: `CLAUDE.md` (enforced mechanically by `.githooks/commit-msg`)
- Cloudflare Workers, Durable Objects, and Workers AI current APIs/limits: `https://developers.cloudflare.com/workers/` (retrieve current docs before changing bindings, migrations, or AI calls)

## Enforced Invariants

`npm run check` fails fast with remediation instructions if any of these break:
- `src/**/*.ts` is strictly Workers-only (no `node:` imports, no Node types in `tsconfig.json`).
- No `as` type assertions in `src/` (except `as const`); parse at boundaries in `src/boundaries.ts`.
- No direct imports of `luxcore.mjs` or `luxcore.wasm` outside `src/luxcore/`.
- No stray `*.json` dumps in the repo root; `.ignore` excludes `worker-configuration.d.ts`, `src/luxcore/luxcore.mjs`, and `PROMPTS.md` from search tools.
