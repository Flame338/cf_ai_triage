# Does LuxCore in a Durable Object fit the Workers Free plan?

**Yes.** On a Workers Free account, the deployed Durable Object (DO) used **1–2 ms** of active CPU to
re-hydrate after eviction (WebAssembly instantiation, indexing 8 runbooks and the first search). A warm
search used **under 1 ms**. Both are well inside the Free plan's 10 ms per-invocation CPU limit, so the
answer holds whether the DO is held to 10 ms or to the DO default of 30 s. The WebAssembly heap is
16 MiB, with a hard cap of 64 MiB, against a 128 MB isolate.

Measured 2026-12-13 on `cf-ai-triage.stevethomas499.workers.dev`, versions `0620cec9` and `bbbb145a`.
The account has no paid subscriptions, so it is on Workers Free. All CPU figures are
`$workers.cpuTimeMs` from Workers Observability invocation logs, not local wall time. That field is
whole milliseconds, and `0` means under 1 ms.

## Size

| | |
|---|---|
| `luxcore.wasm` raw | 290,220 bytes |
| `luxcore.wasm` gzip -9 | 119,147 bytes |
| Deployed Worker upload (Worker, glue, wasm) | 318.14 KiB, 126.82 KiB gzip |
| Worker startup time (reported by `wrangler deploy`) | 2 ms |

## Active CPU per invocation

Each search is two invocations: the stateless Worker (`fetch`) and `MyDurableObject` (`jsrpc`). They
are paired through `$metadata.traceId`. The Worker used 0–1 ms on every request.

| DO invocation | Requests | DO active CPU | DO wall time |
|---|---|---|---|
| First activation ever: new object in a new isolate right after the first deploy | 1 | 7 ms | 44 ms |
| **Cold: hydration after eviction** (confirmed by the `luxcore_hydrated` log line) | 3 | **2, 2, 1 ms** | 39–50 ms |
| Cold after 160 s idle, before the log line existed | 3 | 2, 1, 2 ms | 50–64 ms |
| **Warm search** | 56 | **0 ms on 55, 1 ms on 1** | 34–50 ms |

- **Hydration alone.** The cold invocation minus a warm one comes to about 1–2 ms. That covers
  `instantiateLuxCore()` and indexing 8 runbooks inside `blockConcurrencyWhile()`.
- **Wall time.** It is dominated by RPC and network time, not CPU.
- **Eviction.** The object was evicted after every idle gap tried: 160 s, 180 s and 300 s. This
  matches the documented 70–140 s for objects that cannot hibernate.
- **Ranking.** Every response put the expected runbook first.

## Is the DO held to 10 ms or 30 s?

The probe could not tell, because **neither limit was enforced per request**. The cheapest check was a
temporary Worker, `cf-ai-triage-limits-probe`, on the same Free account. It indexed synthetic runbooks
in a DO and in a plain Worker. It was deleted afterwards.

| Probe | Active CPU | Outcome |
|---|---|---|
| plain Worker, 500 docs | 57 ms | ok |
| plain Worker, 3,000 docs | 166 ms | ok |
| DO, 500 docs | 52 ms | ok |
| DO, 3,000 docs | 128 ms | ok |

Even a plain Free-plan Worker ran past 10 ms without an `exceededCpu` outcome. So in single requests the
10 ms limit is not a hard cutoff, for a DO or a plain Worker. With only a few requests, the probe could
not show how the limit is enforced over sustained traffic. That does not matter at the current size:
the heaviest real invocation, 7 ms, is under 10 ms either way.

## Memory

- **WebAssembly linear memory** was 16 MiB in production, which is the initial size; the
  `luxcore_hydrated` log line reports it. It did not grow, even when the probe indexed 3,000 synthetic
  runbooks.
- **Hard cap.** The build sets `-sMAXIMUM_MEMORY=64MiB`, so one LuxCore instance can never take more than
  half of the 128 MB isolate.
- **JavaScript heap.** Workers Observability does not report it. The wrapper keeps no large JS objects:
  the runbook map and per-call strings.
- **Shared isolates.** Several DO instances can share an isolate, and each one reserves its own 16 MiB.
  Lowering `INITIAL_MEMORY` in `scripts/build-luxcore.sh` would cut that if many objects are planned.

## Cold start with 278 documents rebuilt from SQLite

Measured 2026-12-12 on version `c266220d`. Since M2 the DO keeps its documents in SQLite and rebuilds the
LuxCore index from them at each hydration: 8 runbooks, 20 postmortems and 250 log lines. Figures are
`$workers.cpuTimeMs` for the DO `jsrpc` invocation, paired with its `luxcore_hydrated` log line through
`$metadata.traceId`.

| DO invocation | Idle before | `seeded` | DO active CPU | DO wall time |
|---|---|---|---|---|
| First activation: creates the tables, seeds 278 rows, builds the index | new object | 278 | 22 ms | 60 ms |
| **Cold: rebuild from SQLite after eviction** | ~206 s | 0 | **10 ms** | 57 ms |
| **Cold: rebuild from SQLite after eviction** | ~219 s | 0 | **10 ms** | 57 ms |
| Warm filtered search (`kind=runbook`, ranks every match) | none | — | 3 ms | 37 ms |

- **Eviction.** `hydratedAt` changed after each idle gap, and each cold request logged a new
  `luxcore_hydrated` line with `seeded: 0` and `documents: 278`. `/api/debug/stats` reported
  `docCount` 278 and `byKind` summing to 278 each time, so the rebuilt index has no duplicates.
- **`hydrateMs` reads 0 when deployed.** Timers do not advance during pure CPU work, so use
  `$workers.cpuTimeMs`. Locally, `wrangler dev` reported 12–16 ms of wall time.
- **Where it stands.** Cold start is now at the Free plan's 10 ms limit, up from 1–2 ms with 8 runbooks.
  Two samples, both 10 ms; the field is whole milliseconds. The rise matches the scale estimate below,
  but the split between WebAssembly start-up and indexing was not profiled. More documents will push
  cold starts past 10 ms. As the probe above found, that is not a hard cutoff per request.

## Chaos logs and hibernation (M3, not yet measured)

Each chaos press adds 30 `chaos-` log rows. The console holds WebSockets through the hibernation API, so
the object can leave memory while sockets stay open, and every wake reruns the constructor and rebuilds
the index from SQLite. To bound that rebuild, the DO keeps only the newest 200 chaos rows: at most 478
documents, about 1.7 times the 278 measured above. Expect cold starts above 10 ms at the cap. Reset
deletes the chaos rows and rebuilds the index in place, without `ctx.abort()`, so open sockets survive it.

## Where the limits would start to bite

The probe gives a rough scale. Indexing costs about 0.04–0.1 ms of CPU per ~1 KB runbook: 52 ms for 500
runbooks and 128 ms for 3,000. Hydration would cross 10 ms somewhere around 100–250 runbooks. Past that
point, cold starts depend on how strictly the Free plan enforces CPU limits over time. Persisting the
index instead of rebuilding it on every hydration would avoid this.
