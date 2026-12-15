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
    caption: from Remediate to a verified fix of a real broken deploy, including a deliberate 30 s wait before checking.
  - value: 83 ms
    caption: to diagnose the same failure the second time. The first time, before it was a known error, took 3.9 s.
  - value: "6"
    caption: policy checks before any fix runs. Three can block it, and three can hand it to a person.
summary: An incident responder that runs on Cloudflare Workers. It reads the logs, diagnoses the failure with Llama 3.3, asks a person before risky fixes, applies the fix and then checks whether it worked. A fix that worked is remembered, so the same failure is recognized in milliseconds the next time.
---

## What it is

Triage takes an incident from alert to verified fix. It reads the logs, finds matching runbooks with LuxCore, my C++ search library compiled to WebAssembly, and asks Llama 3.3 on Workers AI for one diagnosis in JSON. A policy then decides whether the fix can run on its own or needs a person. After the fix, Triage waits, reads fresh logs and decides whether the fix worked.

The [live demo](https://cf-ai-triage.outkast.workers.dev) has a second Worker, a small checkout API, that you can break for real. Breaking it deploys a config that stores the discount as the text "15%", so every request throws a real TypeError. Triage rolls the config back, and the fix counts only if fresh requests return no errors. Every visitor gets their own sandbox.

It fits Cloudflare's free plan. A Durable Object per visitor keeps state in SQLite, and a Workflow runs each fix as named steps that resume after a crash and can wait 30 minutes for a person's approval.

## The hard part

The hard part was recognizing a failure it had seen before. Each burst of logs is a little different, so a hash of the logs would miss a repeat. Triage turns each warning and error line into a template, with timestamps, addresses and numbers taken out, and compares that set of templates with its saved known errors. A match needs enough overlap in both directions, so one stray line can't match a large entry. A test runs 100 bursts of each failure type to check that repeats are found and different failures aren't confused.

A match skips the search and the model. The second time the checkout API broke, diagnosis took 83 ms instead of 3.9 s.

The other choice was to trust the model less. Llama returns a confidence score, but the policy never sees it, because 0.95 doesn't mean 95% right. Risk comes from fixed facts about each action instead: whether it can be undone and how much it touches.

## What still bothers me

Three of the four failures are simulated. They write logs and change a stored health value, and their fixes repair nothing. Only the checkout API breaks for real, and only in one way.

There are no accounts. Sandboxes are kept apart, but an approval records whatever name you type. The page also compares diagnosis times only, not the time to a working system, and the numbers above come from one run of the live demo on 14 December.
