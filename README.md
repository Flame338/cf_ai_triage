# Triage

Triage is a Cloudflare Worker that takes a simulated production incident from alert to verified fix. It reads the logs, finds a runbook, asks a human before risky actions, applies the fix, then checks the telemetry to decide whether the fix worked and whether to remember it.

Live: https://cf-ai-triage.outkast.workers.dev
Prompt history: [PROMPTS.md](PROMPTS.md)

## Try it (3 minutes)

1. Open the live link. **How it works** on the Incident page explains the loop.
2. Keep **Real app** selected. Press **Break the real app**. 20 requests to a checkout API fail with a `TypeError`. The errors appear under Live logs.
3. Press **Remediate**. The run goes Logs → Diagnose → Approve → Apply → Verify. Time per phase is shown.
4. Break and remediate again. The run matches a saved known error and skips search and the model. Compare the Diagnose times.
5. Turn on the **Kill switch** and repeat. The run stops at Approval. Approve it on the Incident page or type `approve <run id>` in Chat.
6. Press **Reset Sandbox** (`Alt R`, or `⌥R` on a Mac) to start over. Known errors are kept. `Alt /` (`⌥/`) lists all shortcuts.

## Simulated and real failures

**Simulated (three buttons).** `db_pool_exhaustion`, `upstream_502_cascade` and `oom_memory_leak` repair nothing. They write log bursts into Durable Object SQLite and set health. "Applying" a fix writes a row and changes stored health. The `scenario` parameter (`heals`, `persists` or `silent`) decides which post-fix logs appear, and verification judges that. This shows the control loop, policy gates and audit trail. It does not show self-healing of a production system.

**Real (Break the real app).** A second Worker, `cf-ai-triage-target` in `target/`, is a checkout API. `GET /price` computes a total from a config row in its own SQLite Durable Object. Breaking deploys config v2, which stores the discount as the string `"15%"`. `discount.toFixed(2)` then throws a real `TypeError` on every request. Nothing is faked: the target catches the error at its edge, returns 500, and logs each request (id, route, status, latency, config version, error, stack head, serving Worker version).

- **Binding.** Triage calls the target's `handle` RPC through the `TARGET` service binding. State is keyed by `sandbox:<sid>`, so each visitor gets their own checkout API.
- **Verify it yourself.** **Real checkout API** lists every recorded request. **Call it yourself** sends `GET /price` from your browser to the target's public `workers.dev` address at `/p/<token>/price`. The 128-bit token is a capability URL: knowing it is the permission. Responses carry `x-request-id`, `x-config-version` and `x-worker-version`, and the same id appears as *You*. **Copy curl** gives the terminal version. Triage never uses the public address.
- **Loop.** Break deploys v2 and sends 20 requests through the binding. Triage opens a `bad_config_deploy` incident from the logged errors. The run reads them over the binding as telemetry. `rollback_config` rolls back, keyed by run id, so a retried step does not roll back twice. Verification sends a fresh burst and passes only if the target reports no 5xx after the fix. Those requests join the incident log, so Live logs shows the errors stop. A verified fix enters the Known Error Database, so a second break takes the fast path.
- **Approval.** `rollback_config` is reversible and touches one component, so policy applies it without a human. Turn on the kill switch to see the approval step.
- **Budget.** Free plan: max 32 service-binding calls per request. Break = 20 requests, a deploy and an error read. Verify = 20 requests, a stats read and a request read.
- **Pull, not push.** Triage pulls the target's errors. On Workers Paid, a Tail Worker could push them.
- **Target down.** Break answers 503 and opens no incident. A run whose telemetry call fails ends `needs_human`. A failed rollback or burst leaves verification inconclusive and escalated. Simulated buttons still work.
- **Reset.** Also returns the checkout API to config v1. Target sandboxes delete themselves after 24 hours idle, as Triage's do.

## Assignment mapping

| Requirement | Implementation | Where |
|---|---|---|
| LLM | Llama 3.3 70B on Workers AI (`@cf/meta/llama-3.3-70b-instruct-fp8-fast`), JSON mode, schema limits `actionId` to the action catalog | `src/core/diagnosis.ts`, `AI` binding |
| Workflow and coordination | `RemediationWorkflow` runs named, replayable steps. `step.waitForEvent` for human approval, `step.sleep` for stabilization. One Durable Object holds state, served over RPC. | `src/remediation/workflow.ts`, `src/triage/durable-object.ts` |
| User input | SvelteKit console (Incident, KEDB, Search, Chat) over HTTP, plus a hibernatable WebSocket for live updates. Chat streams from `POST /api/chat/stream` (AI SDK), cites documents and live state, and can approve or reject a waiting run behind a confirm step. No voice. | `web/`, `src/index.ts`, `src/http/` |
| Memory and state | SQLite in the Durable Object: documents, incidents, guard checks, remediations, known errors, verifications, health. Workflow step results persist, so a crashed run resumes at its first unfinished step. | `src/store/schema.ts` |

## The loop

1. **Inject.** `POST /api/chaos/:failureType` writes a 30-row burst and sets health to `DEGRADED`. A seeded PCG32 generator makes each failure type and burst number reproducible.
2. **Collect telemetry.** `collect-telemetry` summarizes level counts, services with WARN or ERROR lines, up to 12 samples, and the distinct **log templates**: WARN/ERROR lines with timestamps, IPs, service names and numbers replaced by `<*>`. That set is the **fingerprint**.
3. **Fast path.** `kedb-lookup` scores the fingerprint against every active Known Error Database entry by Jaccard similarity and containment. One best match above Jaccard 0.4 and containment 0.6 proposes that entry's action. Search and the model are skipped. Misses and ties fall through.
4. **Slow path.** `luxcore-search` fetches 3 runbooks and 2 postmortems using a keyword query built from the samples. `llama-diagnose` sends telemetry and documents to Llama 3.3 and asks for one JSON diagnosis. Invalid output is retried once with the error. A second failure proposes no action and asks a human.
5. **Decide.** `decide-approval` runs six checks and records each under the `decide` phase. `outcome_proposed`, `failure_type_match` and `disruption_budget` deny on failure. `reversible`, `scope` and `kill_switch` require a human on failure. Verdict: `auto`, `require_approval` or `deny`.
6. **Human approval.** `require_approval` parks the run at `step.waitForEvent` for 30 minutes. `POST /api/remediations/:id/approval` answers it. Chat uses the same code: `approve <run id prefix>` or `reject <run id prefix>` echoes the run, action and failed checks. Only an exact `confirm` next message sends it. `/approve` and `/reject` also work and may omit the id when one run waits. The model never sees these commands or any message starting with `/`. Timeout, rejection or an unreadable payload applies nothing.
7. **Apply.** `apply-remediation` re-runs policy against live health, since health can change while waiting. It writes one `remediations` row keyed by run id, so a retry returns the stored result (**idempotent**), and sets health to `HEALING`.
8. **Stabilize and verify.** `emit-post-action` writes the scenario's lines: 6 for `heals` and `persists`, none for `silent`, 1 ms apart after apply. The run sleeps `VERIFY_STABILIZATION_SECONDS` (default 30). `observe-healing` reads the target's logs after that watermark, waiting out the allowed lateness on "not yet". `verify-healing` returns `verified`, `failed` or `inconclusive`.
9. **Keep or drop.**
   - `verified`: `HEALING` → `HEALTHY`. Incident resolves. Fingerprint merges into a KEDB entry, `verified_count` rises, and postmortem `pm-learned-<runId>` is written to SQLite and the search index.
   - `failed`: `HEALING` → `DEGRADED`. Incident stays open. The proposing entry is demoted, so later runs take the slow path.
   - `inconclusive`: no change. Records `escalated_to_human` as a failed check.

[docs/kedb.md](docs/kedb.md) has the fingerprint rules and full verdict table.

## Architecture

```mermaid
flowchart LR
    Browser["Console<br/>web/"]
    Router["Worker router<br/>src/index.ts"]
    DO["MyDurableObject per sandbox<br/>sandbox:&lt;sid&gt;<br/>SQLite, LuxCore WASM, WebSockets"]
    Budget["AiBudget<br/>one global counter"]
    WF["RemediationWorkflow<br/>named, replayable steps"]
    AI["Workers AI<br/>Llama 3.3 70B"]

    Browser -->|"HTTP /api/*, WebSocket upgrade"| Router
    Router -->|"RPC; object accepts the socket"| DO
    Router -->|"create, get, sendEvent"| WF
    WF -->|"RPC, one per step"| DO
    WF -->|"llama-diagnose"| AI
    Router -->|"charge before chat call"| Budget
    WF -->|"charge before diagnose call"| Budget
    DO -->|"health, logs, run events"| Browser
```

All state is written through the visitor's Durable Object. The Workflow keeps only its step results. The router keeps nothing.

## Sandboxes and abuse limits

The demo has no login. Each visitor gets a sandbox. The Worker defends the Workers Free allowance (100,000 requests, 100,000 SQLite row writes and 10,000 neurons a day) against:
- **Sybil**: visitors minting sandboxes to multiply quota.
- **Denial of Wallet**: someone draining the paid AI calls.

- **Sessions.** The first `/api/*` request without a valid cookie gets `__Host-triage_sid`: `crypto.randomUUID()` plus its HMAC-SHA256 under `SESSION_SECRET`. The cookie is `HttpOnly`, `Secure`, `SameSite=Lax`, `Path=/`. The id is read only after `crypto.subtle.verify`. A forged or unsigned value gets a fresh id. No header or query parameter can name a sandbox. Code: `src/http/session.ts`.
- **Silos.** Every route, the WebSocket and the chat stream use `SANDBOXES.getByName("sandbox:<sid>")`. Workflow params carry the sandbox, and every step writes only to it.
- **Run ownership.** `POST /api/remediations` records the run id in `sandbox_runs` before answering 202. Reads, HTTP approvals and chat approvals check that table. Another sandbox's run gets 404, the same as an unknown id.
- **Expiry.** A 24-hour lease runs as the Durable Object alarm. The alarm moves only when under 23 hours remain, so a busy sandbox rewrites it at most hourly. On fire: `ctx.storage.deleteAll()` and sockets close. A returning visitor is re-seeded.
- **Rate limits.** Three Workers rate limiters, 60-second windows. Over the limit: `429` with `Retry-After` and a JSON reason.

| Limiter | Key | Routes | Limit |
|---|---|---|---|
| `AI_LIMITER` | sid | `POST /api/chat`, `POST /api/chat/stream`, `POST /api/remediations` | 10/min |
| `WRITE_LIMITER` | sid | chaos, reset, kill switch, approval, both deletes | 30/min |
| `SANDBOX_LIMITER` | `CF-Connecting-IP` | minting a sid | 5/min |

Limits are approximate and per Cloudflare location. They slow abuse; they do not cap it.

- **AI budget (the hard cap).** A single global **Durable Object** named `budget` (`AiBudget`) charges every Workers AI call before it runs: chat, chat stream, and each `llama-diagnose` attempt, retries included. Each charge is an upper estimate: prompt at 3 characters per token plus full `max_tokens`, at published rates. The limit is 8,000 neurons per UTC day, under the Free plan's 10,000. When spent, or if the budget object is unreachable, AI routes return `503` with `Retry-After` at the next UTC midnight. A run hands its diagnosis to a human. Fast-path, search, chaos and approvals keep working because they never call the model. Code: `src/core/budget.ts`.
- **Target's public address.** `cf-ai-triage-target` answers only `GET` and `OPTIONS` on `/p/<token>/price`. Everything else, including malformed tokens and tokens that open no sandbox, gets 404. The token is 128 random bits, stored in the visitor's target sandbox and looked up via a `capability:<token>` object. Unknown tokens write nothing. `PUBLIC_LIMITER` allows 30 calls a minute per token. The route is read-only. The sandbox id never appears in the URL.
- **Not stopped.** Rotating IPs mint unlimited sandboxes. Each writes about 280 seed rows, so a few hundred could exhaust the day's 100,000 row writes. The Free plan stops rather than bills, so this is a nuisance. The AI budget caps neurons regardless. Next steps: Turnstile on sandbox creation, or a global cap on new sandboxes. The production instance needs its secret set once: `npx wrangler secret put SESSION_SECRET`.

## Design choices

- **LuxCore as WebAssembly inside the Durable Object.** Search is my own C++20 engine, built as a WebAssembly reactor module and instantiated in the object. A lookup is a function call: no network hop, no embedding call, no second service. `src/luxcore/index.ts` copies strings in with `_malloc` and frees every allocation in a `finally`. `luxcore.wasm` is 290,220 bytes raw, 119,147 gzipped. The deployed upload is 318.14 KiB (126.82 KiB gzipped). Sources: [src/luxcore/README.md](src/luxcore/README.md), [docs/free-plan-fit.md](docs/free-plan-fit.md).
  *Cost:* the index does not persist. A managed index such as Vectorize survives eviction and scales past one object, but adds a network call per search and an embedding model.
- **SQLite is truth; the index is a cache.** The constructor rebuilds the index from `SELECT id, title, body FROM documents` inside `blockConcurrencyWhile`, on every cold start and wake from hibernation. Drift cannot persist. A failed incremental update rebuilds in place (`SearchIndex.apply`), which keeps WebSockets open where `ctx.abort()` would close them.
  *Cost:* cold start grows with the corpus. On Workers Free, 278 seeded rows took 10 ms active CPU after eviction, against 1–2 ms for 8 runbooks (`$workers.cpuTimeMs`, [docs/free-plan-fit.md](docs/free-plan-fit.md)). The object keeps only the newest 200 chaos rows.
- **Model confidence stays out of policy.** The model returns `confidence` and the decoder validates it, but `ApprovalContext` takes only the outcome's status. Confidence never reaches `decideApproval`, because the number is uncalibrated: 0.95 does not mean 95% correct. Risk comes from fixed action attributes. `terminate_idle_transactions` is irreversible and `rollback_last_deploy` is service-wide, so both always need a human.
  *Cost:* a hedged diagnosis and a certain one get the same treatment.
- **Template-set overlap, not an exact hash.** A 30-line burst can miss a template, and a hash of the whole set would then change completely, so an exact lookup misses a known failure. Matching compares sets: **containment** carries the match, since dropout removes templates from one side only, and **Jaccard** stops a one-template set matching a large entry.
  *Cost:* two thresholds and a tie rule. `test/unit/templates.test.ts` checks 100 bursts per failure type for recall and cross-failure false matches.

## Not built

- **Voice input.** Chat is typed only.
- **No accounts.** Sandboxes are isolated, but users are not identified. The approval `by` field is any string of 1–64 characters, so the audit trail holds an unverified name. Chat answers record `chat`.
- **Only diagnosis time is compared.** The run card puts a fast-path run's lookup-to-decision time beside the last slow-path run's, from guard check timestamps. Postmortems record end-to-end time, but nothing compares them.

## Run it

Needs Node 26 (the CI version) and a Cloudflare account. Workers AI has no local emulator. `wrangler.jsonc` binds `AI` to `remote`, so `npm run dev` calls your account and needs `wrangler login`.

```sh
npm install
cp .dev.vars.example .dev.vars   # set SESSION_SECRET to a long random string
npm run dev              # console at the printed address
npm run check            # the gate: typecheck, architecture, unit, workers, target and upstream tests
npm run deploy:upstream  # upstream discounts Worker in upstream/; deploy first
npm run deploy:target    # checkout API in target/; deploy second
npm run deploy
```

- **Order.** Deploy `cf-ai-triage-discounts` (`upstream/`), then `cf-ai-triage-target` (`target/`), then `cf-ai-triage`. Wrangler rejects a service binding to a Worker that does not exist.
- **Workers Builds.** Add separate projects on this repo for `upstream/` and `target/` (deploy command `npx wrangler deploy`), deployed ahead of root Triage.
- **Previews.** A Triage preview's `TARGET` binding calls the deployed target, never a preview of it.
- **Other scripts.** `npm run test` (both vitest projects), `npm run test:unit` (Node only), `npm run cf-typegen` (after binding changes), `npm run repomap` (modules and exports).
- **WASM rebuild.** `npm run build:luxcore` needs emsdk with Emscripten 4.0.0 and a LuxCore checkout, read from `EMSDK` and `LUXCORE_DIR`. Not needed to run or deploy: `luxcore.wasm` and its glue are committed.

## API

Every route runs in the caller's sandbox, named by the `__Host-triage_sid` cookie.

| Method and path | Does |
|---|---|
| `GET /api/ws` | Console WebSocket; sends a state snapshot on connect |
| `GET /api/state` | Health, document counts, recent logs, kill switch, recent run ids, stored chat |
| `GET /api/search?q=&limit=&kind=` | Ranked hits with snippets. `limit` 1–20. `kind`: `runbook`, `postmortem` or `log` |
| `GET /api/debug/stats` | Index size, counts by kind, WASM heap bytes, last hydration |
| `POST /api/chaos/:failureType` | Injects one burst. 409 unless health is `HEALTHY` |
| `POST /api/reset` | Own sandbox only: deletes chaos rows, resolves the incident, returns to `HEALTHY`. Keeps KEDB and generated postmortems |
| `GET /api/remediations` | Recent runs with stages and audit trail |
| `POST /api/remediations` | Starts a run. Optional `{"scenario":"heals"\|"persists"\|"silent"}`. 202 |
| `GET /api/remediations/:id` | One run: stages, guard checks, output, error |
| `POST /api/remediations/:id/approval` | Body `{"approved":true,"by":"name"}`. 202 |
| `POST /api/chat` | Answers from runbooks, postmortems and live state, or handles `approve`, `reject`, `confirm`. Body `{"message":"..."}`, plus `"approver"` to sign `confirm`. The newest `pm-learned-*` for the last incident's failure type always gets a postmortem slot |
| `POST /api/chat/stream` | Same chat as an AI SDK UI message stream |
| `GET /api/known-errors` | KEDB entries with templates and counts |
| `DELETE /api/known-errors` | Empties KEDB; the next incident takes the slow path |
| `GET`, `POST /api/kill-switch` | Read or set. While on, every action needs a human |
| `DELETE /api/postmortems/:id` | Deletes one generated postmortem. Only `pm-learned-*` ids |

## Layout

Imports point down this table. `npm run check` fails on an upward import.

| Layer | Role |
|---|---|
| `src/core/` | Functional core: action catalog, approval policy, chaos generators, diagnosis prompt and retry, log templates, postmortem builder, seed corpus, boundary parsers. Pure; runs on Node; never names `SqlStorage` or `Env` |
| `src/luxcore/` | Wrapper over the LuxCore WASM build, plus generated `.mjs` and `.wasm` |
| `src/store/` | SQLite schema, migrations, row queries |
| `src/remediation/` | Workflow, approval guard, KEDB. Each a shell over `src/core/` |
| `src/triage/` | `MyDurableObject` (one per sandbox), the `SearchIndex` rebuilt from SQLite, the global `AiBudget` |
| `src/http/` | Session cookies, rate limits, AI budget check, run lookups, chat commands, chat stream |
| `src/index.ts` | HTTP router and the Worker's export surface |
| `target/` | The checkout API Triage fixes, calling `upstream/` over `DISCOUNTS`. Imports only `src/core/` |
| `upstream/` | The upstream discounts Worker (`cf-ai-triage-discounts`). Imports only `src/core/` |

`scripts/check-architecture.mjs` also rejects `node:` imports and `as` casts in `src/`, dead exports, unqueried tables, computed or duplicate Workflow step names, preview bindings that drift, and doc paths that no longer exist.

## Tests and CI

`npm run check` is the only gate. It typechecks, runs the architecture rules, then runs three vitest projects:
- `test/unit/`: Node. Imports only vitest and `src/core/`.
- `test/workers/`: `workerd` via `@cloudflare/vitest-plugin`. Drives the real Durable Object, routes and Workflow, with the target running beside Triage through its service binding.
- `target/test/`: the checkout API alone.

`npm run test:e2e` drives the built console in Chrome through break, remediate, verify, the KEDB fast path, the kill switch, reset, search and chat. It starts `wrangler dev --local` with fresh state and swaps Workers AI for a stub Worker (`web/e2e/ai-stub.mjs`) that returns a fixed diagnosis, so it needs no Cloudflare account. It fails on any browser error, failed request or 5xx. CI runs it as a second job.

Workers tests use `introspectWorkflowInstance` to skip sleeps and script or fail `llama-diagnose`, so the whole loop runs without calling Workers AI. `.github/workflows/ci.yml` runs the same command on every PR and push to `main`.

## Prompt history

[PROMPTS.md](PROMPTS.md) holds the prompts as typed. The `UserPromptSubmit` hook (`.claude/hooks/log-prompt.mjs`) appends them. They are then trimmed by hand to drop confirmations and setup. Every AI-assisted commit ends with a `Prompt: Mn` trailer and a `Co-Authored-By` trailer. `.githooks/commit-msg` rejects commits without them. Example: `git log --grep "Prompt: M5"`.

This README was drafted with Claude.
