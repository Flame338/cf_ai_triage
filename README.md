# Triage

Triage is a Cloudflare Worker that takes a simulated production incident from first alert to verified fix. It reads the logs, finds the remediation, asks a human when the action is risky, applies it, then reads the telemetry afterwards to decide whether the fix worked and whether to remember it.

Live: https://cf-ai-triage.stevethomas499.workers.dev

Prompt history: [PROMPTS.md](PROMPTS.md)

## Try it in three minutes

1. Open the live link. **How it works** on the Incident page explains the loop in three steps.
2. **Real app** is selected. Press **Break the real app**. Twenty real requests to a checkout API Worker fail with a `TypeError`, and the errors appear under Live logs.
3. Press **Remediate**. Watch the run move through Logs, Diagnose, Approve, Apply and Verify: it searches the runbooks, gets a diagnosis from Llama 3.3, rolls the config back, waits, and verifies that new requests succeed. Time per phase shows how long each step took.
4. Break it again and remediate. This time the run matches the saved known error and skips search and the model: compare the Diagnose times.
5. Turn the **Kill switch** on and repeat. The run now stops at Approval until you approve it, on the Incident page or by typing `approve <run id>` in Chat.
6. Press **Reset Sandbox** (or `Alt R`, `⌥R` on a Mac) to start over. Your known errors are kept. Press `Alt /` (`⌥/` on a Mac) for every keyboard shortcut.

## Three failures are simulated, one is real

The three simulated chaos buttons repair no real service. They write bursts of log lines into Durable Object SQLite. "Applying" a fix writes a row and changes the stored health state. What the system logs after the fix is chosen by the `scenario` parameter, which is `heals`, `persists` or `silent`, and that choice is what the verification step then judges. So this demonstrates the control loop, the policy gates and the audit trail. It does not demonstrate self-healing of a real production system.

Everything outside the simulated failure is real: the Workflow, the Durable Object, its SQLite, the WebAssembly search index, and the Workers AI call.

**Break the real app** uses a second Worker, `cf-ai-triage-target` in `target/`: a tiny checkout API whose `GET /price` computes a total from a config row in its own SQLite Durable Object. The button deploys config v2, which stores the discount as the string `"15%"`, the kind of mistake a config push makes. The pricing code's `discount.toFixed(2)` then throws a real `TypeError` on every request. There is no artificial throw. The target catches the error at its edge, answers 500, and records each request: its id, route, status, latency, config version, the error and the first lines of its stack, and the id of the Worker version that served it.

- **Reaching it.** Triage calls the target's `handle` RPC method through the `TARGET` service binding and keys its state by the same `sandbox:<sid>` name, so each visitor breaks and heals their own checkout API.
- **Check it yourself.** You don't have to take the console's word for any of this. Under **Real checkout API**, the console shows every request your checkout API recorded, as it recorded it. **Call it yourself** sends `GET /price` from your browser straight to the target's own address on `workers.dev`, not through Triage. The response carries `x-request-id`, `x-config-version` and `x-worker-version` headers, and the same request id then appears in the list marked *You*. The address is a capability URL, `/p/<token>/price`: a random 128-bit token stands in for your sandbox, so knowing the URL is the permission to call it. **Copy curl** gives the same call for a terminal. The target's public address serves nothing else, and Triage's own calls never use it.
- **The loop.** The button deploys v2 and sends 20 real requests through the binding. Triage then opens a `bad_config_deploy` incident from the errors the target logged. A run for that incident reads those errors over the binding as its telemetry, and search, diagnosis, policy and approval work as they do for the simulated failures. Applying `rollback_config` rolls the config back, keyed by the run, so a retried step does not roll back twice. Verification sends a fresh burst and passes only when the target reports no 5xx since the fix. Those requests then join the incident log under the errors, as the target recorded them, so Live logs shows the errors stop. A verified fix enters the Known Error Database like any other, so a second break takes the fast path.
- **Approval.** `rollback_config` is reversible and touches one component, so the policy applies it without a human. Turn the kill switch on to see the approval step.
- **Budget.** On the Free plan a request may make at most 32 service-binding calls. A break is 20 requests plus a deploy and an error read. A verification is 20 requests plus a stats read and a request read.
- **Pull, not push.** Triage pulls the target's errors, so the binding points one way. On the Workers Paid plan a Tail Worker could push them instead.
- **When the target is down.** The button answers 503 and opens no incident. A run whose telemetry call fails ends `needs_human` with the reason, and a rollback or burst that fails leaves the verification inconclusive and escalated. The simulated buttons keep working.
- **Reset.** Reset Sandbox also puts the visitor's checkout API back on config v1. A target sandbox deletes itself after 24 hours without calls, like Triage's.

## How it maps to the assignment

| Requirement | What Triage uses | Where |
|---|---|---|
| LLM | Llama 3.3 70B on Workers AI, `@cf/meta/llama-3.3-70b-instruct-fp8-fast`, called in JSON mode with a schema that restricts `actionId` to the action catalog | `src/core/diagnosis.ts`, `AI` binding in `wrangler.jsonc` |
| Workflow and coordination | `RemediationWorkflow` on Cloudflare Workflows runs the loop as named steps, with `step.waitForEvent` for human approval and `step.sleep` for the stabilization window. A single Durable Object holds all state and answers over RPC. | `src/remediation/workflow.ts`, `src/triage/durable-object.ts` |
| User input | A SvelteKit console (Incident, KEDB, Search and Chat routes) over HTTP plus a hibernatable WebSocket for live updates. Its Chat route streams answers through the AI SDK from `POST /api/chat/stream`, citing documents and live state, and can approve or reject a waiting run behind a confirm step. Voice is not built. | `web/`, `src/index.ts`, `src/http/` |
| Memory and state | SQLite inside the Durable Object holds documents, incidents, guard checks, remediations, known errors, verifications and health. Workflows stores each step result, so a crashed instance replays finished steps and resumes at the first unfinished one. | `src/store/schema.ts` |

## The loop

1. **Inject a failure.** `POST /api/chaos/:failureType` writes one burst of 30 log rows for `db_pool_exhaustion`, `upstream_502_cascade` or `oom_memory_leak`, and moves health to `DEGRADED`. A burst comes from a seeded PCG32 generator, so one failure type and burst number always draw the same lines.
2. **Collect telemetry.** `collect-telemetry` summarizes the incident's lines into level counts, the services with WARN or ERROR lines, up to 12 sample messages, and the set of distinct log templates. A template is a WARN or ERROR line with its timestamps, IPs, service names and numbers replaced by `<*>`. That set is the incident's fingerprint.
3. **Look the fingerprint up, the fast path.** `kedb-lookup` scores the fingerprint against every active Known Error Database entry by Jaccard similarity and containment. A single best entry above Jaccard 0.4 and containment 0.6 proposes that entry's action, and the run skips both search and the model. A miss or a tie falls through.
4. **Search and diagnose, the slow path.** `luxcore-search` asks the LuxCore index for 3 runbooks and 2 postmortems from a keyword query built out of the samples. `llama-diagnose` then sends the telemetry and those documents to Llama 3.3 and asks for one JSON diagnosis. A reply that fails validation goes back to the model once with the error. If the second reply fails too, the run proposes no action and asks for a human.
5. **Decide.** `decide-approval` runs six checks and records every one, passed or failed, under the run's `decide` phase. `outcome_proposed`, `failure_type_match` and `disruption_budget` deny the action when they fail. `reversible`, `scope` and `kill_switch` require a human when they fail. The verdict is `auto`, `require_approval` or `deny`.
6. **Wait for a human.** On `require_approval` the instance parks at `step.waitForEvent` for 30 minutes. `POST /api/remediations/:id/approval` sends the answer. Chat sends the same answer through the same code: a message of exactly `approve <run id prefix>` or `reject <run id prefix>` echoes the run, its action and the failed checks, and only a next message of exactly `confirm` sends it. `/approve` and `/reject` work the same way and may leave out the id when one run is waiting. The console's Chat tab shows the echo as a confirmation card whose Confirm sends `confirm` signed with the saved approver name. The model never reads these commands, nor any other message starting with `/`. A timeout, a rejection and an unreadable payload all end the run with nothing applied.
7. **Apply, with a re-check.** `apply-remediation` runs the policy again against live health, because health can change while a run waits for a human. It then writes one row to `remediations` and moves health to `HEALING`. The row is keyed by run id, so a retried step returns the stored result instead of applying twice.
8. **Stabilize and verify.** `emit-post-action` writes the lines the scenario calls for, 6 of them for `heals` and `persists` and none for `silent`, timed 1 ms apart just after the apply time. The run sleeps for `VERIFY_STABILIZATION_SECONDS`, 30 by default. `observe-healing` then asks the target what it logged after that watermark, waiting out its allowed lateness when the answer is "not yet", and `verify-healing` judges that observation as `verified`, `failed` or `inconclusive`.
9. **Keep the fix, or do not.** `verified` moves `HEALING` to `HEALTHY`, resolves the incident, merges the fingerprint into a Known Error Database entry, raises its `verified_count`, and writes a generated postmortem `pm-learned-<runId>` into SQLite and the search index, where the next incident can find it. `failed` moves `HEALING` back to `DEGRADED`, keeps the incident open, and demotes the entry that proposed the fix so later runs take the slow path. `inconclusive` changes nothing and records `escalated_to_human` as a failed check.

[docs/kedb.md](docs/kedb.md) has the fingerprint rules and the full verdict table.

## Architecture

```mermaid
flowchart LR
    Browser["SvelteKit console<br/>web/"]
    Router["Worker router<br/>src/index.ts"]
    DO["MyDurableObject, one per visitor<br/>sandbox:&lt;sid&gt;<br/>SQLite, LuxCore WASM index<br/>hibernatable WebSockets"]
    Budget["AiBudget<br/>one global counter"]
    WF["RemediationWorkflow<br/>named, replayable steps"]
    AI["Workers AI<br/>Llama 3.3 70B"]

    Browser -->|"HTTP /api/*"| Router
    Browser -->|"upgrade /api/ws"| Router
    Router -->|"RPC"| DO
    Router -->|"forwards the upgrade, the object accepts the socket"| DO
    Router -->|"create, get, sendEvent"| WF
    WF -->|"RPC, one call per step"| DO
    WF -->|"llama-diagnose"| AI
    Router -->|"charge before each chat call"| Budget
    WF -->|"charge before each diagnose call"| Budget
    DO -->|"pushes health, logs and run events"| Browser
```

All application state is written through the visitor's own Durable Object. The Workflow keeps nothing of its own beyond its step results, and the router keeps nothing at all.

## Visitor sandboxes and abuse limits

The live demo has no login. Each visitor instead gets a sandbox of their own, and the Worker defends the Workers Free plan (100,000 requests, 100,000 SQLite row writes and 10,000 Workers AI neurons a day) against two kinds of abuse: Sybil visitors who mint sandboxes to multiply their quota, and Denial of Wallet, where someone drives the paid parts until the free allowance is gone.

**Sessions.** The first `/api/*` request without a valid cookie gets a `__Host-triage_sid` cookie holding `crypto.randomUUID()` and its HMAC-SHA256 under the `SESSION_SECRET` secret, marked `HttpOnly`, `Secure`, `SameSite=Lax` and `Path=/`. The sandbox id is read from that cookie only, after `crypto.subtle.verify` checks the signature. An unsigned, forged or malformed value gets a fresh id, and no header or query parameter can name a sandbox, so a visitor cannot fix someone else's session or pick an id to dodge the per-sandbox limits. The code is in `src/http/session.ts`.

**Silos.** Every route, the WebSocket and the chat stream talk to `SANDBOXES.getByName("sandbox:<sid>")`. A run's Workflow params carry the sandbox it came from, and every step writes back to that sandbox only. Reset Sandbox resets the visitor's own sandbox. A new sandbox seeds itself with the corpus, as Reset Sandbox leaves it.

**Run ownership.** The Workflows binding can look up any run id, so `POST /api/remediations` records the new id in the sandbox's `sandbox_runs` table before it answers 202. Reading a run, approving it over HTTP and approving it from chat all check that table first, and answer 404 for a run the sandbox did not start, the same as for an id that never existed.

**Expiry.** A sandbox holds a 24-hour lease as its Durable Object alarm. To save row writes, the alarm only moves once less than 23 hours are left, so a busy sandbox rewrites it at most once an hour. When the alarm fires, the object calls `ctx.storage.deleteAll()` and closes its sockets. If the visitor comes back, the sandbox seeds itself again.

**Admission control.** Three Workers rate limiters, each counting over 60 seconds, answer `429 Too Many Requests` with `Retry-After` and a JSON reason:

| Limiter | Key | Routes | Limit |
|---|---|---|---|
| `AI_LIMITER` | sid | `POST /api/chat`, `POST /api/chat/stream`, `POST /api/remediations` | 10 a minute |
| `WRITE_LIMITER` | sid | chaos, reset, kill switch, approval, both deletes | 30 a minute |
| `SANDBOX_LIMITER` | `CF-Connecting-IP` | minting a new sid | 5 a minute |

These limits are approximate and counted per Cloudflare location, so they slow abuse down but cannot cap it. The hard cap on spend is the `AiBudget` Durable Object, a single global instance named `budget`. Before each Workers AI call (the chat answer, the chat stream, and each `llama-diagnose` attempt, retries included), it charges an upper estimate of the call's neurons against `AI_DAILY_NEURONS`: the prompt at 3 characters a token plus the full `max_tokens`, at the model's published per-token rates, which is 8,000 a UTC day, under the Free plan's 10,000. One object counts every call, so the cap holds exactly. Once the day's budget is spent, or if the budget object cannot be reached, AI routes answer `503` with `Retry-After` set to the next UTC midnight. A Workflow run then hands its diagnosis to a human. Known-error fast-path runs, search, chaos and approvals keep working, because they never call the model. The estimate is in `src/core/budget.ts`.

**The checkout API's public address.** `cf-ai-triage-target` answers only `GET` and `OPTIONS` on `/p/<token>/price`. Anything else gets 404, and so does a token that is malformed or opens no sandbox. The token is 128 random bits, kept in the visitor's target sandbox and looked up through an object named `capability:<token>`. An unknown token writes nothing, so guessing tokens leaves no state behind. `PUBLIC_LIMITER` allows 30 calls a minute per token. The route is read-only: it prices a basket and records the request, the same as a call from Triage. The sandbox id never appears in the URL, and no header names a sandbox.

**What this does not stop.** Rotating IP addresses mints as many sandboxes as the attacker has addresses. Each new sandbox writes about 280 seed rows, so a few hundred new sandboxes from rotating addresses could use up the day's 100,000 row writes and the request allowance. That is a nuisance, not a bill, since the Free plan stops rather than charges. The AI budget still caps neuron spend whatever the number of sandboxes. Turnstile on sandbox creation, or a global cap on new sandboxes, would be the next step. The production instance needs its secret once: `npx wrangler secret put SESSION_SECRET`.

## Design choices

**LuxCore as WebAssembly inside the Durable Object.** Search is my own C++20 engine, built to a WebAssembly reactor module and instantiated inside the object, so a lookup is a function call into linear memory with no network hop, no embedding call and no second service to pay for or keep in sync. The wrapper in `src/luxcore/index.ts` copies strings in with `_malloc` and frees every allocation in a `finally` block. `luxcore.wasm` is 290,220 bytes raw and 119,147 bytes gzipped, and the deployed Worker upload is 318.14 KiB, 126.82 KiB gzipped, per [src/luxcore/README.md](src/luxcore/README.md) and [docs/free-plan-fit.md](docs/free-plan-fit.md). The cost is that the index does not persist. A managed index such as Vectorize would survive eviction and scale past one object, at the price of a network call per search and an embedding model in the path.

**SQLite is the source of truth, the index is a cache.** The constructor rebuilds the whole index from `SELECT id, title, body FROM documents` inside `blockConcurrencyWhile`, on every cold start and every wake from hibernation. That makes index drift impossible to persist, and it makes a failed incremental update recoverable: `SearchIndex.apply` catches the error and rebuilds in place, which keeps open WebSockets alive where `ctx.abort()` would close them. The cost is that cold start grows with the corpus. On Workers Free, rebuilding 278 seeded rows took 10 ms of active CPU on two cold invocations after eviction, against 1 to 2 ms when the index held only 8 runbooks. Those are `$workers.cpuTimeMs` values from Workers Observability, measured on the deployed Worker and written up in [docs/free-plan-fit.md](docs/free-plan-fit.md). To bound the growth, the object keeps only the newest 200 chaos rows.

**Model confidence is kept out of the policy.** The model returns a `confidence` field and the decoder validates it, but `ApprovalContext` takes the outcome's status only, so confidence cannot reach `decideApproval`. The number is not calibrated. A 0.95 from a 70B model is not a 95 percent chance that the action is right, so risk comes from fixed attributes of the action instead. `terminate_idle_transactions` is marked irreversible because terminated transactions roll back, and `rollback_last_deploy` is marked service-wide, so both always need a human whatever the model says. The cost is that a hedging diagnosis and a certain one get the same treatment.

**Template-set overlap, not an exact hash.** A burst draws 30 lines at random, so a burst can miss one of a failure's templates. Any missing template changes the set, and a hash of the whole set then changes completely, so an exact lookup misses a failure it has already seen and fixed. Matching compares sets instead. Containment carries the match, since dropout removes templates from one side only, and Jaccard stops a one-template set matching a large entry. The cost is two thresholds to tune and a tie rule, where a hash would need neither. `test/unit/templates.test.ts` checks 100 consecutive bursts per failure type for recall and for cross-failure false matches.

## Not built yet

- **Voice input.** Chat is typed only.
- **No user accounts.** Visitors are isolated from each other, but nobody is identified within a sandbox. The approval payload only checks that `by` is a string of 1 to 64 characters, so the audit trail records an unverified name. An answer sent from chat is recorded as `chat`.
- **Only diagnosis time is compared.** The run card puts a fast-path run's time from KEDB lookup to decision next to the last slow-path run's, read from the guard check timestamps. Each generated postmortem records its own end-to-end time to resolve, but nothing compares those.

## Run it

You need Node 26, the version CI uses, and a Cloudflare account. Workers AI has no local emulator, and `wrangler.jsonc` sets the `AI` binding to `remote`, so even `npm run dev` calls your account and needs you to be logged in to Wrangler.

```sh
npm install
cp .dev.vars.example .dev.vars   # then set SESSION_SECRET to a long random string
npm run dev      # wrangler dev, console at the printed address
npm run check    # the gate: typecheck, architecture rules, unit tests, workers tests
npm run deploy:target   # the checkout API in target/; deploy it first
npm run deploy   # wrangler deploy
```

Wrangler refuses to deploy a Worker whose service binding names a Worker that does not exist, so `cf-ai-triage-target` must be deployed before Triage. With Workers Builds, that is a second project on this repository with root directory `target/` and deploy command `npx wrangler deploy`. A Triage preview's `TARGET` binding calls the deployed target, never a preview of it.

Other scripts: `npm run test` runs both vitest projects, `npm run test:unit` runs the Node tests alone, `npm run cf-typegen` regenerates `worker-configuration.d.ts` after a binding change, and `npm run repomap` prints every module and its exports.

`npm run build:luxcore` rebuilds the WebAssembly module. It needs emsdk with Emscripten 4.0.0 and a LuxCore checkout, neither of which is in this repo, and it reads their paths from `EMSDK` and `LUXCORE_DIR`. You do not need either to run or deploy Triage, because `luxcore.wasm` and its glue are committed.

## API

Every route runs in the caller's own sandbox, named by the `__Host-triage_sid` cookie the first response sets.

| Method and path | What it does |
|---|---|
| `GET /api/ws` | Upgrades to the console WebSocket and sends a state snapshot at once |
| `GET /api/state` | Health, document counts, recent log lines, kill switch, recent run ids, the stored chat |
| `GET /api/search?q=&limit=&kind=` | Ranked hits with snippets. `limit` is 1 to 20, `kind` is `runbook`, `postmortem` or `log` |
| `GET /api/debug/stats` | Index size, counts by kind, WebAssembly heap bytes, last hydration |
| `POST /api/chaos/:failureType` | Injects one burst. Returns 409 while health is not `HEALTHY` |
| `POST /api/reset` | In the caller's sandbox only: deletes the chaos rows, resolves the incident, returns to `HEALTHY`. Keeps the Known Error Database and generated postmortems |
| `GET /api/remediations` | The recent runs with their stages and audit trail |
| `POST /api/remediations` | Starts a run. Optional body `{"scenario":"heals"\|"persists"\|"silent"}`. Returns 202 |
| `GET /api/remediations/:id` | One run's stages, guard checks, output and error |
| `POST /api/remediations/:id/approval` | Answers a waiting run. Body `{"approved":true,"by":"name"}`. Returns 202 |
| `POST /api/chat` | Answers a question from the runbooks, postmortems and live state, or handles an `approve`, `reject` or `confirm` command. Body `{"message":"..."}`, plus `"approver"` to sign a `confirm`. The newest `pm-learned-*` for the last incident's failure type always gets a postmortem slot |
| `GET /api/known-errors` | Every Known Error Database entry with its templates and counts |
| `DELETE /api/known-errors` | Empties the Known Error Database, so the next incident takes the slow path |
| `GET /api/kill-switch`, `POST /api/kill-switch` | Reads or sets the switch. While it is on, every action needs a human |
| `DELETE /api/postmortems/:id` | Deletes one generated postmortem. Only `pm-learned-*` ids are accepted |

## Layout

Imports point down this table, and `npm run check` fails the build when one points back up.

| Layer | Role |
|---|---|
| `src/core/` | Functional core: action catalog, approval policy, chaos generators, diagnosis prompt and retry, log templates, postmortem builder, seed corpus, boundary parsers. Pure, runs on Node, never names `SqlStorage` or `Env` |
| `src/luxcore/` | Wrapper over the LuxCore WebAssembly build, plus the generated `.mjs` and `.wasm` |
| `src/store/` | SQLite schema, migrations and row queries |
| `src/remediation/` | The Workflow, the approval guard and the Known Error Database, each as a shell over `src/core/` |
| `src/triage/` | `MyDurableObject`, one per visitor sandbox, the `SearchIndex` it rebuilds from SQLite, and the global `AiBudget` |
| `src/http/` | Session cookies, rate limits and the AI budget check, run lookups, chat commands and the chat stream |
| `src/index.ts` | HTTP router and the Worker's export surface |
| `target/` | The checkout API Worker Triage really fixes. It may import only `src/core/` |

`scripts/check-architecture.mjs` enforces more than the layer direction. It rejects `node:` imports and `as` casts in `src/`, dead exports, tables nothing queries, computed or duplicated Workflow step names, preview bindings that drift from the top-level ones, and repo paths named in the docs that no longer exist.

## Tests and CI

`npm run check` is the only gate. It typechecks the Worker and the tests, runs the architecture rules, then runs three vitest projects: `test/unit/` on Node, which may import only vitest and `src/core/`; `test/workers/` on `workerd` through `@cloudflare/vitest-plugin`, which drives the real Durable Object, HTTP routes and Workflow instances, with the checkout API built from `target/` running beside Triage behind its service binding; and `target/test/` for the checkout API alone. The workers tests use `introspectWorkflowInstance` to skip sleeps and to script or fail the `llama-diagnose` step, so the whole loop is covered without calling Workers AI. `.github/workflows/ci.yml` runs the same command on every pull request and every push to `main`.

## Prompt history

The assignment asks for prompt history, so [PROMPTS.md](PROMPTS.md) holds the prompts as typed, appended by the `UserPromptSubmit` hook in `.claude/hooks/log-prompt.mjs` and then trimmed by hand to drop confirmations and setup chores. Every AI-assisted commit ends with a `Prompt: Mn` trailer naming its milestone and a `Co-Authored-By` trailer, and `.githooks/commit-msg` rejects a commit that is missing them. One milestone reads back with `git log --grep "Prompt: M5"`.

This README was drafted with Claude as well.
