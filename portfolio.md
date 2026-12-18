---
title: Triage
line: An incident responder on Cloudflare Workers that takes an outage from alert to a verified fix
language: TypeScript
status: active
featured: true
keywords: [cloudflare, workers, durable, objects, workflows, llama, ai, incident, on-call, observability, remediation, self-healing, sqlite, typescript]
source: https://github.com/Flame338/cf_ai_triage
numbers:
  - value: 37.5 s
    caption: from Remediate to a verified fix of a broken checkout deploy, including a 30 s stabilization wait.
  - value: 83 ms
    caption: to diagnose a repeat failure from the Known Error Database, down from 3.9 s on the first LLM run.
  - value: "6"
    caption: policy checks before any fix runs—three can block it outright, and three require a human approval.
summary: An incident responder on Cloudflare Workers that reads incident logs, diagnoses failures with LuxCore WASM search and Llama 3.3, gates risky fixes behind human approval, applies fixes to a real checkout Worker, and verifies fresh traffic before remembering what worked.
---

## What it is

Triage automates an on-call incident loop on Cloudflare Workers. When an alert fires, it collects error logs, searches runbooks and past postmortems using LuxCore (my C++20 search engine compiled to WebAssembly), and asks Llama 3.3 on Workers AI for a structured JSON diagnosis. A deterministic policy decides whether the proposed action can run automatically or needs human approval. After applying the fix, Triage waits for stabilization, checks fresh traffic, and records verified fixes so repeat incidents resolve without calling the model again.

The [live demo](https://cf-ai-triage.outkast.workers.dev) runs Triage alongside two real target Workers—a checkout API (`target/`) and an upstream discounts service (`upstream/`)—with four live failure modes you can trigger and inspect in your own isolated sandbox:

1. **Bad config deploy:** pushes a string discount (`"15%"`) that throws a `TypeError` (`500`), fixed automatically by rolling back config.
2. **Corrupted price cache:** poisons cached SQLite rows with malformed JSON (`SyntaxError`), fixed by an irreversible cache purge that requires human approval.
3. **Upstream discounts outage:** takes down the separate discounts Worker (`503` → `502`), mitigated by opening checkout's circuit breaker to serve static fallback pricing.
4. **Silent pricing bug:** deploys a 125% discount that still returns HTTP `200` with negative totals, caught by payload invariant checks and fixed via config rollback.

The whole system runs on Cloudflare's free plan: one SQLite Durable Object per visitor sandbox, a global Durable Object enforcing a daily Workers AI neuron cap, and a Cloudflare Workflow running durable, replayable steps that can pause up to 30 minutes waiting for human approval.

## The hard part

Recognizing repeat incidents reliably was trickier than calling the LLM. Because individual log bursts vary slightly, hashing the whole set of error lines misses repeats whenever one template drops out. Instead, Triage normalizes every warning and error line into a template (stripping timestamps, IPs, pod names, and numbers) and matches template sets using both containment and Jaccard overlap—requiring enough overlap in both directions so a single stray line cannot match a larger known error. A unit test checks 100 bursts per failure type to verify recall and zero cross-failure collisions.

On a repeat break of the checkout API, hitting the Known Error Database cut diagnosis time from 3.9 s to 83 ms by skipping search and Workers AI entirely.

The other deliberate constraint was keeping model confidence out of policy decisions. Llama outputs a confidence score for the UI, but the approval guard ignores it because uncalibrated probabilities are unreliable. Whether a fix needs a human depends strictly on static action metadata (reversibility and blast-radius scope), disruption budget, and the kill switch.

## What still bothers me

There are no user accounts—sandboxes are isolated by signed cookies, but the approval audit trail accepts whatever name you type—and the console compares diagnosis times rather than full end-to-end recovery time. The timing figures above come from a single run of the live demo on December 14.
