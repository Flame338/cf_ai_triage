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

After a fix applies, `emit-post-action` calls `RemediationTarget.perform`, `observe-healing` asks the target what it logged after `appliedAtMs`, and `verify-healing` judges that observation (`judge` in `src/core/effects.ts`).

The simulator writes 6 lines just after `appliedAtMs` and counts the lines with `created_at > appliedAtMs`. The `scenario` param sets what they are: `heals` (INFO, the default), `persists` (the failure continues) or `silent` (no lines). It has no background noise, so it reports no control period and any WARN or ERROR line fails the fix:

| Verdict | When | Health | Incident | KEDB |
|---|---|---|---|---|
| verified | lines, none WARN or ERROR | HEALING to HEALTHY | resolved | retain: the fast-path entry, the active entry with the same action that matches, or a new `ke-<runId>`. Templates are merged and `verified_count` goes up by one. The entry `ke-<runId>` gets one generated postmortem, `pm-learned-<runId>`, written and indexed when its first fix is verified, so later searches find it. Later verified fixes of the same entry leave it as it is, so fast-path runs add no near-copies; if it was deleted, the next verified fix writes it again. |
| failed | any WARN or ERROR line | HEALING to DEGRADED | open | not retained. A fast-path entry gets `failed_count + 1` and becomes `demoted`, so later runs take the slow path. |
| inconclusive | no lines, logs still arriving, or nothing to observe | unchanged | open | unchanged. `escalated_to_human` is written as a failed check. |

## Fallback after a failed fast-path fix

A failed verdict on a fast-path fix does not end the run. `plan-fallback` demotes the entry (above) and decides, from live state, what happens next (`planFallback` in `src/core/fallback.ts`):

- If this incident has already used its `DISRUPTION_BUDGET` of 2 remediations, the run stops and escalates to a human.
- Otherwise, if the failed action is `reversible`, `compensate-kedb-fix` asks the target to undo it. The simulator always can. The checkout API can undo `rollback_last_deploy` (a redeploy of the same artifact) and reports a skipped undo for anything else, which leaves the fix in place. An undo is not a remediation, so it does not spend the budget.
- The run then searches and diagnoses once more (`luxcore-search-fallback`, `llama-diagnose-fallback`, which spends `AiBudget`), and the second proposal passes the same `decide`, `await-approval`, `apply` and `verify` gates. Its rows are keyed `<runId>-fallback` and its guard checks sit under `fallback:<phase>`, so the first attempt's stored results are never replayed and each verdict counts once. A fix verified here is retained as `ke-<runId>-fallback`.
- If the slow path proposes nothing the policy allows, `escalate-fallback` records `escalated_to_human`. A second failed fix also stays with a human: a run makes at most two fixes.

`docs/statecharts/KedbFallback.tla` models this run and TLC checks that a run makes at most two fixes, stays within the budget, demotes the entry once, never proposes it again, undoes only reversible actions, and always ends healed or escalated, including when the engine replays an apply step after a crash. `fallback.mmd` is its chart.

To rehearse it, open an active entry on the KEDB page and press Poison entry (`POST /api/known-errors/<id>/poison`). The entry then proposes `rollback_last_deploy`, which the policy allows for any failure, with a human's approval, and which cannot fix a bad config.

A target whose healthy state logs some WARN lines reports a control period from before the incident, and the fix is judged against that rate instead of against zero (`failingAllowance`).

The `verifications` row, keyed by run id, is written in the same transaction as these changes. A retried step finds the row and returns the stored verdict, so `verified_count` and `failed_count` count each run once.

Reset Sandbox keeps the KEDB. `DELETE /api/known-errors` empties it.
