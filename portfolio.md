---
title: Triage
line: An incident responder on Cloudflare Workers that takes an outage from alert to a verified fix
language: TypeScript
status: active
featured: true
keywords: [cloudflare, workers, durable, objects, workflows, llama, ai, mcp, evals, incident, on-call, observability, slo, remediation, self-healing, sqlite, tla+, typescript]
source: https://github.com/Flame338/cf_ai_triage
numbers:
  - value: 37.5 s
    caption: from Remediate to a verified fix of a broken checkout deploy, including a 30 s stabilization wait.
  - value: 83 ms
    caption: to diagnose a repeat failure from the Known Error Database, down from 3.9 s on the first LLM run.
  - value: $0
    caption: to host it. The whole system, per-visitor sandboxes included, runs on the Workers free plan.
summary: An incident responder on Cloudflare Workers that diagnoses failures in a real checkout service with LuxCore WASM search and Llama 3.3, holds risky fixes for human approval, and checks fresh traffic before remembering what worked.
---

## What it is

Triage automates an on-call incident loop on Cloudflare Workers. When an alert fires, it collects error logs, searches runbooks and past postmortems using LuxCore (my C++20 search engine compiled to WebAssembly), and asks Llama 3.3 on Workers AI for a structured JSON diagnosis. A deterministic policy decides whether the proposed fix can run automatically or needs human approval. After applying the fix, Triage waits for things to settle, checks fresh traffic, and records verified fixes so repeat incidents resolve without calling the model again.

The [live demo](https://cf-ai-triage.outkast.workers.dev) runs Triage alongside two real Workers, a checkout API and an upstream discounts service, with four failure modes you can trigger in your own isolated sandbox:

1. **Bad config deploy:** a string discount (`"15%"`) throws a `TypeError`. Fixed automatically by rolling back the config.
2. **Corrupted price cache:** malformed JSON in cached rows throws a `SyntaxError`. Fixed by a cache purge, which can't be undone, so it waits for a human.
3. **Upstream outage:** the discounts Worker goes down and checkout returns `502`. Mitigated by opening a circuit breaker to serve fallback pricing.
4. **Silent pricing bug:** a 125% discount returns HTTP `200` with negative totals. Caught by payload invariant checks and rolled back.

With live traffic on, nobody has to press a button: Triage probes checkout every 3 s against a 99% SLO and starts a run on its own when the error budget burns too fast. Each sandbox is also reachable as an MCP server, so an outside agent can search runbooks and approve fixes.

## The hard part

Recognizing repeat incidents reliably was trickier than calling the LLM. Log bursts vary slightly, so hashing the whole set of error lines misses a repeat whenever one line drops out. Instead, Triage normalizes each warning and error line into a template (stripping timestamps, IPs, pod names and numbers) and compares template sets by overlap in both directions, so a single stray line can't match a larger known error. A deterministic evaluation suite checks recall and zero cross-failure collisions across clean, noisy, mixed and unknown bursts. On a repeat break of the checkout API, the Known Error Database cut diagnosis from 3.9 s to 83 ms by skipping search and the model entirely.

Remembering fixes creates the opposite problem: a known fix can go stale. When a remembered fix fails verification, the same run demotes it, undoes the fix if it can, and falls back to search and diagnosis for one more attempt, within the incident's disruption budget and the daily AI cap. Otherwise it escalates to a human. I modeled this path in TLA+ and checked it with TLC: at most two fixes per run, the budget is never exceeded, a demoted entry is never proposed again, and every run ends healed or escalated, even when the workflow engine replays a step after a crash.

The other deliberate constraint was keeping model confidence out of policy. Llama reports a confidence score for the UI, but the approval guard ignores it because uncalibrated probabilities are unreliable. Whether a fix needs a human depends only on what the action is (whether it can be undone and how much it touches), the disruption budget and the kill switch.

## What still bothers me

There are no user accounts. Sandboxes are isolated, but the approval audit trail records whatever name a person or MCP client supplies. The fallback can only truly undo a failed fix when that fix was a redeploy; otherwise it leaves the fix in place. Live model evaluation is opt-in outside CI, and the timing figures above come from a single run of the live demo on December 14.
