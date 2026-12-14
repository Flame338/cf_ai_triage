# Known Error Database and post-action verification

A remediation run follows the MAPE-K loop. It monitors (`collect-telemetry`), analyzes (`kedb-lookup`, or else `luxcore-search` and `llama-diagnose`), plans (`decide-approval`, `await-approval`), executes (`apply-remediation`), and checks the result (`emit-post-action`, `stabilize`, `observe-healing`, `verify-healing`). The Known Error Database (KEDB) is the knowledge part. It keeps the fixes that verification confirmed, and the 4R case-based reasoning cycle (retrieve, reuse, revise, retain) runs over it.

## Fingerprints

`templateOf` (`src/core/templates.ts`) turns a WARN or ERROR line into a template. It replaces timestamps, IPs, service and pod names, and numbers with units by `<*>`, and keeps the level. An incident's fingerprint is the sorted set of distinct templates over every WARN and ERROR line of its burst, post-action lines included. It is not taken from the 12 lines in `Telemetry.samples`.

Each failure type has 5 or 6 templates.

## Why exact hashing drifts

`buildBurst` draws 30 lines. From line 7 on, a line is healthy INFO with 10% probability. Every other line picks one of the failure's 6 generators uniformly, and one generator is INFO. In the first 6 lines, ERROR picks are rerolled. So an ERROR template gets about 21.6 draws at 1/6 each, and goes missing from a burst with probability (5/6)^21.6, about 1.9%. A WARN template misses less often.

Any missing template changes the set. A hash of the whole set then changes completely, so an exact lookup misses. Measured over 20,000 bursts per type:

| Failure | Templates | Burst set differs from full set | 12-sample set differs from full set |
|---|---|---|---|
| db_pool_exhaustion | 5 | 6.2% | 31.9% |
| upstream_502_cascade | 6 | 7.9% | 56.2% |
| oom_memory_leak | 6 | 6.4% | 56.7% |

upstream_502_cascade has four ERROR templates, which predicts about 7.6%. Taking the set from only 12 samples cuts the draws in half and makes dropout much more likely.

## Matching

`matchTemplates` compares the incident's set with each active entry:

- Jaccard: |A ∩ B| / |A ∪ B|
- containment: |A ∩ B| / min(|A|, |B|), which is 1 when dropout removed templates from one side

A match needs Jaccard ≥ 0.4 and containment ≥ 0.6 (`MATCH_THRESHOLD`), and a single best entry. A tie for the top is a miss. Over the same 20,000 bursts, the worst same-failure pair scored Jaccard 0.4 and containment 0.67. Bursts of different failures shared no template.

## Fast path and slow path

A hit on an active entry proposes the entry's action and skips search and diagnosis. A miss or a tie falls through to the slow path. Both record the `kedb` phase in `guard_checks`: `source` is `kedb` or `llama`, and `kedb_match` holds the scores. Both rows pass either way: a miss is the normal way into the slow path, not a failed check. Both then pass the same `decide-approval`, `await-approval` and `apply-remediation` gates, so the kill switch and the risk checks still hold on a hit.

## Verification

After a fix applies, `emit-post-action` calls `RemediationTarget.perform`, and the run sleeps `VERIFY_STABILIZATION_SECONDS`. `observe-healing` then calls `RemediationTarget.observe` with the `appliedAtMs` watermark. A target whose logs arrive late answers `not_yet` with the time its allowed-lateness window closes; the run sleeps until then (`await-lateness`) and asks once more (`observe-late`). `verify-healing` judges only that observation, with `judge` in `src/core/effects.ts`; it never reads the sandbox's log rows itself.

The simulator writes 6 lines just after `appliedAtMs` and counts the lines with `created_at > appliedAtMs`. The `scenario` param sets what they are: `heals` (INFO, the default), `persists` (the failure continues) or `silent` (no lines). It has no background noise, so it reports no control period and any WARN or ERROR line fails the fix:

| Verdict | When | Health | Incident | KEDB |
|---|---|---|---|---|
| verified | lines, none WARN or ERROR | HEALING to HEALTHY | resolved | retain: the fast-path entry, the active entry with the same action that matches, or a new `ke-<runId>`. Templates are merged and `verified_count` goes up by one. A generated postmortem `pm-learned-<runId>` is written and indexed, so later searches find it. |
| failed | any WARN or ERROR line | HEALING to DEGRADED | open | not retained. A fast-path entry gets `failed_count + 1` and becomes `demoted`, so later runs take the slow path. |
| inconclusive | no lines, logs still arriving, or nothing to observe | unchanged | open | unchanged. `escalated_to_human` is written as a failed check. |

The real target (`src/remediation/cloudflare-target.ts`, off unless `REMEDIATION_TARGET` is `cloudflare`) observes through the Workers Observability Telemetry API. It reads 5 minutes after the fix once 2 more minutes of allowed lateness have passed, and a 30-minute control period before the incident. A real system always logs some WARN lines, so the fix fails only when the window holds more failing lines than the control rate predicts plus three standard deviations (`failingAllowance`). Logs are kept for 7 days; an older control period is `inconclusive`. A fix the target could not carry out (a refused rollback, say) is `inconclusive` with the target's reason.

The `verifications` row, keyed by run id, is written in the same transaction as these changes. A retried step finds the row and returns the stored verdict, so `verified_count` and `failed_count` count each run once.

Reset Demo keeps the KEDB. `DELETE /api/known-errors` empties it.
