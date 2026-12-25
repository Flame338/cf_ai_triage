# Triage

Triage is a Cloudflare Workers incident-response demo backed by SQLite Durable Objects, a WebAssembly full-text search engine (LuxCore), Workers Workflows, and Workers AI. When an incident starts, it collects errors, matches them against saved known errors or searches runbooks and asks Llama 3.3 for a diagnosis, gates risky fixes behind human approval, applies the fix, and verifies that fresh traffic is clean before recording what worked.

- Live demo: https://cf-ai-triage.outkast.workers.dev
- Prompt history: [PROMPTS.md](PROMPTS.md)

## Quick walkthrough (3 minutes)

1. Open the live demo and keep **Bad config** selected. Click **Push bad config** to deploy a broken pricing config to the checkout API Worker (`target/`) and send 20 requests that fail with a `TypeError`.
2. Click **Remediate**. The Workflow runs through Logs, Diagnose, Approve, Apply, and Verify, showing per-phase timing as it goes.
3. Break and remediate **Bad config** a second time. The error fingerprint matches the saved entry in the Known Error Database (KEDB), skipping LuxCore search and the LLM call.
4. Try **Poisoned cache** (**Poison cache**). Purging the price cache is marked irreversible, so policy pauses the run for human approval even with the kill switch off. You can approve it on the Incident page or in Chat (`approve <run id>` followed by `confirm`).
5. Try **Upstream outage** (breaks the separate `upstream/` discounts Worker so checkout returns `502`, fixed by opening the circuit breaker for fallback pricing) and **Silent bug** (deploys a 125% discount that returns HTTP `200` with negative totals, caught by payload invariant checks).
6. Click **Reset Sandbox** (`Alt+R` / `⌥R`) to restore healthy state while keeping learned KEDB entries. Press `Alt+/` (`⌥/`) for the keyboard shortcut list.

## Real vs. simulated failures

### Real checkout API (`target/` + `upstream/`)

Triage operates on a real checkout Worker (`cf-ai-triage-target` in `target/`) that serves `GET /price` using a SQLite Durable Object (`TargetObject`) and calls a separate discounts Worker (`cf-ai-triage-discounts` in `upstream/`, `DiscountsObject`) over the `DISCOUNTS` service binding. Each visitor gets isolated state keyed by `sandbox:<sid>`.

Four failure modes break and repair actual runtime behavior:

| Mode | What breaks | How Triage fixes it | Approval |
|---|---|---|---|
| **Bad config** (`bad_config_deploy`) | Deploys config v2 with discount `"15%"` (string), so `discount.toFixed(2)` throws a `TypeError` (`500`). | `rollback_config` restores v1, keyed by run ID and guarded by a monotonic fence. | Auto (unless kill switch is on) |
| **Poisoned cache** (`corrupted_price_cache`) | Writes malformed JSON into `price_cache`, causing `SyntaxError` (`500`) on `GET /price`. | `purge_price_cache` clears the cache so quotes recompute from config. | Human required (`reversible: false`) |
| **Upstream outage** (`upstream_discounts_outage`) | Puts `upstream/` into outage mode (`503`), cascading `502 Bad Gateway` responses from checkout. | `enable_discounts_circuit_breaker` switches checkout to static fallback pricing (`200`, `x-pricing-mode: fallback`). | Auto (unless kill switch is on) |
| **Silent bug** (`silent_pricing_bug`) | Deploys config v3 (125% discount) so checkout returns HTTP `200` with negative totals. | Payload invariant checks flag the bad totals; `rollback_config` restores v1. | Auto (unless kill switch is on) |

To verify outside Triage, open **Checkout API** on the Incident page and click **Call it yourself** (or **Copy curl**). Your browser calls the target Worker's public capability URL (`/p/<token>/price`) directly, and the request shows up in the table tagged **You** alongside `x-request-id`, `x-config-version`, `x-pricing-mode`, and `x-worker-version`. Triage itself always talks to `target/` over its `TARGET` service binding.

- **Free-plan service-binding budget:** Triage batches traffic through `runBurst` on `TARGET` to stay under the Workers Free per-request subrequest cap.
- **Target unavailable:** If `target/` cannot be reached during break, Triage returns `503` without opening an incident. During remediation, unreachable telemetry hands off to a human (`needs_human`), and a failed fix or verification burst ends `inconclusive`.
- **Reset:** Restores checkout config to v1, clears `price_cache`, closes the discounts circuit breaker, and resets `upstream/` to healthy. Target and upstream sandboxes expire automatically after 24 hours idle.

### Simulated failures (backend test harness)

The console only exposes the four real failure modes above. Three deterministic PCG32 log-burst types (`db_pool_exhaustion`, `upstream_502_cascade`, `oom_memory_leak`) remain in the backend (`POST /api/chaos/:failureType` + optional `scenario`: `heals`, `persists`, `silent`) to back the 278-document seeded search corpus and exercise failed/inconclusive verification and KEDB demotion in automated tests.

## Assignment mapping

| Requirement | Implementation | Where |
|---|---|---|
| LLM | Llama 3.3 70B on Workers AI (`@cf/meta/llama-3.3-70b-instruct-fp8-fast`) with JSON schema mode constrained to `ACTION_IDS` | `src/core/diagnosis.ts`, `AI` binding |
| Workflow & coordination | `RemediationWorkflow` runs named, replayable steps (`step.waitForEvent` for approval, `step.sleep` for stabilization) over Durable Object RPC | `src/remediation/workflow.ts`, `src/triage/durable-object.ts` |
| User input | SvelteKit console (Incident, KEDB, Search, Chat) over HTTP + hibernatable WebSocket. Chat streams via `POST /api/chat/stream` (AI SDK), cites documents/state, and supports two-step approval commands. No voice input. | `web/`, `src/index.ts`, `src/http/` |
| Memory & state | Durable Object SQLite tables for documents, incidents, guard checks, remediations, known errors, verifications, chat history, and health | `src/store/schema.ts` |

## Remediation loop

1. **Inject:** `POST /api/chaos/:failureType` opens an incident and either breaks the target/upstream Worker and runs a 20-request burst, or writes a 30-line simulated log burst.
2. **Collect telemetry (`collect-telemetry`):** Summarizes log level counts, affected services, up to 12 sample lines, and normalized **log templates** (timestamps, IPs, pod/service names, and numbers replaced with `<*>`). The distinct template set is the incident fingerprint.
3. **Fast path (`kedb-lookup`):** Compares the fingerprint against active KEDB entries using Jaccard similarity (≥ 0.4) and containment (≥ 0.6). A unique best match proposes that entry's action and skips search and the LLM; misses and ties fall through.
4. **Slow path (`luxcore-search` + `llama-diagnose`):** Queries LuxCore for 3 runbooks and 2 postmortems, then asks Llama 3.3 for a structured JSON diagnosis. Invalid JSON or schema errors are retried once with the validation error; a second failure escalates to a human.
5. **Policy check (`decide-approval`):** Evaluates and records six checks: `outcome_proposed`, `failure_type_match`, and `disruption_budget` deny on failure; `reversible`, `scope`, and `kill_switch` require human approval on failure.
6. **Human approval (`await-approval`):** When approval is required, the workflow waits up to 30 minutes on `step.waitForEvent`. Operators can answer from the Incident page (`POST /api/remediations/:id/approval`) or in Chat (`approve` / `reject` followed by an exact `confirm` message; commands never reach the LLM).
7. **Apply (`apply-remediation` + `emit-post-action`):** Re-evaluates policy against live health, writes an idempotent `remediations` row keyed by run ID (with a fence token), sets health to `HEALING`, and executes the target action.
8. **Stabilize & verify (`stabilize`, `observe-healing`, `verify-healing`):** Waits `VERIFY_STABILIZATION_SECONDS` (default 30 s), sends a fresh traffic burst (or reads post-action simulated logs), checks both HTTP 5xx and pricing payload invariants, and records `verified`, `failed`, or `inconclusive`.
9. **Learn or demote:**
   - `verified`: resolves the incident (`HEALTHY`), merges templates into the KEDB entry, increments `verified_count`, and indexes a learned postmortem (`pm-learned-<runId>`).
   - `failed`: returns health to `DEGRADED`, leaves the incident open, and demotes any KEDB entry that proposed the failed action so future runs take the slow path.
   - `inconclusive`: leaves health unchanged and records an `escalated_to_human` check.

See [docs/kedb.md](docs/kedb.md) for fingerprint math and the full verdict table.

### Live traffic and SLO burn-rate auto-triage

The Incident page can drive the loop with no clicks after the break. With **Traffic** on, the console calls `POST /api/traffic` every 3 s. Each tick sends one real request through the checkout API's public capability route (the service binding reaches `/p/<token>/price`, so `PUBLIC_LIMITER` and the capability lookup run for real), then evaluates the SLO over everything the API served in the last minute: probes, bursts, verify traffic and anyone's `curl`.

- **SLI:** a `GET /price` is good unless it answers 5xx, or answers 2xx with a payload that fails a pricing invariant, so the silent 200 OK bug burns budget too. Client errors and rate-limited probes do not count.
- **Alert:** SLO 99%; the alert fires while both the 15 s and the 60 s window burn budget at ≥ 14.4× (at least 4 events in the short window), so it stops within one short window of recovery (`src/core/slo.ts`).
- **Auto-triage:** with **Auto-triage** on, a firing alert on an open real incident starts `RemediationWorkflow` exactly as Remediate would. The sandbox claims the incident in one transaction, so it starts at most one automatic run per incident and none while a run started since the incident opened, and a failed fix waits for a human instead of looping on the AI budget. `AI_LIMITER`, the AI budget, the approval policy and the kill switch apply unchanged.
- **Quotas:** traffic pauses while the tab is hidden and stops itself after 5 minutes (at most 100 requests).

## Architecture

```mermaid
flowchart LR
    Browser["Console (web/)"]
    Router["Triage Worker (src/index.ts)"]
    DO["MyDurableObject (sandbox:&lt;sid&gt;)<br/>SQLite, LuxCore WASM, WebSockets"]
    Budget["AiBudget (global counter)"]
    WF["RemediationWorkflow"]
    AI["Workers AI (Llama 3.3 70B)"]
    Target["Checkout Worker (target/)<br/>TargetObject DO"]
    Upstream["Discounts Worker (upstream/)<br/>DiscountsObject DO"]

    Browser -->|"HTTP /api/*, WebSocket"| Router
    Browser -.->|"Direct /p/&lt;token&gt;/price"| Target
    Router -->|"RPC + WS upgrade"| DO
    Router -->|"create, get, sendEvent"| WF
    Router -->|"TARGET binding"| Target
    WF -->|"RPC per step"| DO
    WF -->|"TARGET binding"| Target
    WF -->|"llama-diagnose"| AI
    Router -->|"charge before chat"| Budget
    WF -->|"charge before diagnose"| Budget
    Target -->|"DISCOUNTS binding"| Upstream
    DO -->|"live state, logs, runs"| Browser
```

Persistent state lives in the visitor's Durable Objects (`MyDurableObject`, `TargetObject`, `DiscountsObject`), while `RemediationWorkflow` holds step results and `src/index.ts` stays stateless.

## Sandboxes and abuse limits

Because the demo has no login, each visitor gets an isolated sandbox while the Worker protects the Workers Free daily allowance (100k requests, 100k SQLite row writes, 10k AI neurons) from sandbox-minting and AI quota drain:

- **Signed session cookies:** The first `/api/*` request without a valid `__Host-triage_sid` cookie receives a random UUIDv4 signed with HMAC-SHA256 (`SESSION_SECRET`, `HttpOnly; Secure; SameSite=Lax; Path=/`). Sandboxes are always addressed as `sandbox:<sid>` from the verified cookie—never from headers or query parameters (`src/http/session.ts`).
- **Run ownership:** `POST /api/remediations` inserts `(run_id, started_at)` into `sandbox_runs` before returning `202`. Reads and approvals verify ownership against that table and return `404` for runs belonging to another sandbox.
- **24-hour expiry:** Each sandbox Durable Object schedules a 24-hour alarm that refreshes at most once per hour; on expiry it calls `ctx.storage.deleteAll()` and closes WebSockets.
- **Per-location rate limiters (60 s windows, `429` + `Retry-After`):**
  - `AI_LIMITER` (per `sid`): 10/min across `/api/chat/stream` and `POST /api/remediations`
  - `WRITE_LIMITER` (per `sid`): 30/min across chaos, reset, kill switch, approvals, and deletes
  - `SANDBOX_LIMITER` (per `CF-Connecting-IP`): 5/min for minting new sessions
  - `TRAFFIC_LIMITER` (per `sid`): 30/min on `POST /api/traffic`; an auto-triage run it starts also takes an `AI_LIMITER` slot
  - `PUBLIC_LIMITER` on `target/` (per capability token): 30/min on `GET /p/<token>/price`
- **Global AI budget (`AiBudget`):** A single global Durable Object charges an upper-bound neuron estimate before every Workers AI call (chat, stream, and each diagnosis attempt/retry), capped at 8,000 neurons per UTC day. When exhausted, AI endpoints return `503` with `Retry-After` until UTC midnight while KEDB fast-path runs, search, chaos, and approvals continue working (`src/core/budget.ts`).
- **Capability URLs:** `target/` exposes only `GET`/`OPTIONS /p/<token>/price` publicly using a 128-bit random token mapped through a `capability:<token>` object. Unknown tokens write no state and return `404`.
- **Known gap:** Rotating IPs can still mint new sandboxes (~280 seed rows each), which on Workers Free hits the daily row-write cap rather than incurring charges. Adding Turnstile or a global daily sandbox cap would close that. Set `SESSION_SECRET` once in production with `npx wrangler secret put SESSION_SECRET`.

## Design choices

- **LuxCore compiled to WASM inside the Durable Object:** Search runs in-process via a C++20 engine (`luxcore.wasm`, ~290 KB raw / ~119 KB gzipped), avoiding network hops and embedding API calls. `src/luxcore/index.ts` frees all WASM allocations in `finally` blocks. The trade-off is that the in-memory index does not survive eviction; see [src/luxcore/README.md](src/luxcore/README.md) and [docs/free-plan-fit.md](docs/free-plan-fit.md).
- **SQLite as source of truth, LuxCore as cache:** On every cold start or hibernation wake, the DO rebuilds the index from `documents` inside `blockConcurrencyWhile`. Failed incremental updates rebuild in place (`SearchIndex.apply`) instead of aborting the DO and dropping WebSockets. To bound cold-start CPU (10 ms measured at 278 seeded docs), chaos logs are capped at the newest 200 rows.
- **Deterministic policy instead of LLM confidence:** Llama returns a `confidence` number for display, but `decideApproval` ignores it because LLM confidence scores are poorly calibrated. Approval requirements come strictly from static action properties (`reversible`, `scope`) plus the kill switch and disruption budget.
- **Template-set overlap instead of exact hashes:** Individual log bursts occasionally drop a template, which breaks exact set hashing. Matching on containment (≥ 0.6) and Jaccard (≥ 0.4) tolerates dropout without letting a single noisy line match a large entry (`test/unit/templates.test.ts`).

## Limitations

- No voice input (text chat only).
- No user accounts: sandboxes are isolated, but approval `by` names are unverified free text (1–64 chars).
- The UI compares diagnosis duration (fast path vs. last slow path), not full end-to-end time to recovery.

## Local development and deployment

Requires Node 26 and a Cloudflare account (`wrangler login`) because `AI` uses a remote binding (`wrangler.jsonc`).

```sh
npm install
cp .dev.vars.example .dev.vars   # set SESSION_SECRET to a long random string
npm run dev                      # builds web/ and starts local Wrangler
npm run check                    # typecheck, architecture checks, svelte-check, web build, all 4 vitest projects
npm run deploy:upstream          # 1. deploy cf-ai-triage-discounts (upstream/)
npm run deploy:target            # 2. deploy cf-ai-triage-target (target/)
npm run deploy                   # 3. deploy cf-ai-triage
```

- **Deploy order:** Deploy `upstream/`, then `target/`, then the root Worker so each service binding (`DISCOUNTS`, `TARGET`) resolves. For Workers Builds, configure separate projects for `upstream/` and `target/`.
- **Previews:** Preview deployments bind `TARGET` to the deployed `cf-ai-triage-target` Worker.
- **Useful scripts:** `npm run test:unit` (fast Node tests for `src/core/`), `npm run test:e2e` (Playwright console tests against local Wrangler + `web/e2e/ai-stub.mjs`, no Cloudflare account required), `npm run cf-typegen`, `npm run repomap`.
- **Rebuilding LuxCore WASM:** `npm run build:luxcore` requires Emscripten 4.0.0 (`EMSDK`) and a local LuxCore checkout (`LUXCORE_DIR`). Not needed for normal dev/deploy because `src/luxcore/luxcore.wasm` and glue are committed.

## API

All routes operate on the caller's sandbox via the `__Host-triage_sid` cookie.

| Method and path | Description |
|---|---|
| `GET /api/ws` | Console WebSocket; immediately sends a full state snapshot |
| `GET /api/state` | Current health, document counts, recent logs, kill switch, auto-triage, recent run IDs, chat history |
| `GET /api/search?q=&limit=&kind=` | Ranked LuxCore hits with snippets (`limit` 1–20; `kind`: `runbook`, `postmortem`, or `log`) |
| `GET /api/debug/stats` | Index size, document counts by kind, WASM heap bytes, last hydration timing |
| `POST /api/chaos/:failureType` | Triggers a real or simulated failure (`409` unless currently `HEALTHY`) |
| `POST /api/reset` | Resets sandbox logs, incident state, checkout API config/cache/breaker, and upstream discounts while keeping KEDB and learned postmortems |
| `GET /api/real-app/requests` | Recent requests recorded by the visitor's checkout API Worker |
| `GET /api/real-app/capability` | Public `/p/<token>/price` capability URL for calling the visitor's checkout API directly |
| `GET /api/remediations` | Recent remediation runs with stages and audit checks |
| `POST /api/remediations` | Starts a remediation workflow (`202`); optional `{"scenario":"heals"\|"persists"\|"silent"}` for simulated failures |
| `GET /api/remediations/:id` | Single run details: stages, guard checks, output, and error |
| `POST /api/remediations/:id/approval` | Sends human approval or rejection (`{"approved":true,"by":"name"}`, `202`) |
| `POST /api/chat/stream` | Streaming AI SDK UI message endpoint grounded in retrieved docs + live state, or approval commands |
| `GET /api/known-errors` | Active and demoted KEDB entries with templates and verification counts |
| `POST /api/known-errors/<id>/poison` | Point an active entry at `rollback_last_deploy`, which cannot fix it, to rehearse the fast-path fallback |
| `DELETE /api/known-errors` | Clears KEDB entries so future incidents take the slow path |
| `GET`, `POST /api/kill-switch` | Reads or toggles the kill switch (when enabled, every action requires human approval) |
| `GET`, `POST /api/auto-triage` | Reads or toggles auto-triage (`{"enabled":true}`); returns it with the last run it started |
| `POST /api/traffic` | One live traffic tick: a probe through the public capability route, the SLO burn rate, and the auto-triage outcome |
| `DELETE /api/postmortems/:id` | Deletes a generated postmortem (`pm-learned-*` IDs only) |

## Repository layout

Imports flow strictly down the `src/` layers, enforced by `scripts/check-architecture.mjs`:

| Path | Responsibility |
|---|---|
| `src/core/` | Pure domain logic and wire types (actions, policy, chaos, diagnosis, chat, invariants, KEDB templates, boundary decoders, seed corpus). Runs on Node with no Cloudflare runtime types. |
| `src/luxcore/` | Memory-safe wrapper around the compiled LuxCore WASM module |
| `src/store/` | SQLite schema, migrations, and query helpers |
| `src/remediation/` | `RemediationWorkflow`, approval guard, KEDB persistence, and `RemediationTarget` adapters |
| `src/triage/` | `MyDurableObject`, `AiBudget`, LuxCore `SearchIndex`, write-path broadcaster, and incident/simulator helpers |
| `src/http/` | Session cookies, rate limits, AI budget admission, run lookups, and chat handlers |
| `src/index.ts` | HTTP router and Worker entrypoint exports |
| `web/` | SvelteKit 5 console built to `web/build` and served as static Worker assets |
| `target/` | Checkout API Worker (`cf-ai-triage-target`), sharing only `src/core/` |
| `upstream/` | Upstream discounts Worker (`cf-ai-triage-discounts`), sharing only `src/core/` |

## Tests and CI

`npm run check` runs on every PR and push via `.github/workflows/ci.yml`. It executes typechecks across all TypeScript configs, `scripts/check-architecture.mjs`, `svelte-check`, a production `web/` build, and four Vitest projects:

- `test/unit/`: pure `src/core/` tests on Node
- `test/workers/`: `workerd` integration tests via `@cloudflare/vitest-plugin` running Triage alongside `target/` and `upstream/` (using `introspectWorkflowInstance` to stub sleeps and LLM calls)
- `target/test/`: checkout API tests
- `upstream/test/`: upstream discounts Worker tests

A separate CI job runs `npm run test:e2e`, driving the built console in Chrome through all four real failure modes, KEDB fast-path reuse, human approval, kill switch, reset, search, and chat error handling.

## Prompt history

Prompts are captured in [PROMPTS.md](PROMPTS.md) via `.claude/hooks/log-prompt.mjs` and lightly trimmed to remove routine confirmations. Non-`chore:` commits include `Prompt: M<n>` and `Co-Authored-By` trailers validated by `.githooks/commit-msg`.
