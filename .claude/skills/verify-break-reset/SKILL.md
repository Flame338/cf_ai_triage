---
name: verify-break-reset
description: Model-check Triage's break/reset/settle saga on the checkout API and the remediation workflow under step replay with TLA+. Use before changing break, reset, settleBreak, config deploys or fences, applyNow, verifyNow, the rollback key, or the workflow's steps and approval timeout.
---

# Verify break, reset and remediation replay

Two TLA+ models of the places where Triage's actors interleave. Each action in a model is one Durable Object transaction or one checkout API call, as in the code.

## The rules

**Break/reset/settle** (`BreakResetSaga.tla`). Two breaks and one reset race over the Triage Durable Object (health, burst counter) and the checkout API (config, newest fence).

| Rule | In plain words | Harm if it breaks |
|---|---|---|
| `SettledBrokenMeansIncidentOpen` | Once no break or reset is mid-flight, a broken config means an incident is open. | The checkout API fails with nothing on the console to fix it. |
| `SettledIncidentMeansBroken` | Once no break or reset is mid-flight, an open incident means the config is broken. | A leftover incident that no fix can ever resolve. |
| `EndsConsistent` | Eventually incident and config agree for good (weak fairness on every break and reset step). | Same as the two above, forever. |
| `BrokenMeansIncidentOpen` | At every moment, a broken config means an incident is open. | A short window where the API fails while health says HEALTHY. |

All four hold on the current code because `serviceTarget.reset` takes a fence first (`reserveReset`), deploys v1 with it, and only then clears the books, and `clearIncidents` clears only if no break opened after that fence. The `clear_first_reset` variant, which clears before it deploys v1, breaks `BrokenMeansIncidentOpen`: a break whose deploy lands between those two calls leaves the config broken with no incident until that break's own restore.

**Remediation replay** (`RemediationReplay.tla`). One run of `RemediationWorkflow`; each `step.do` body may run again when its result is lost (`MaxReplays`). A human may answer or not, anyone may flip the kill switch at any time, and once during the run a reset and a newer bad-config break may replace the incident.

| Rule | In plain words |
|---|---|
| `AppliedOncePerRun` | A replayed `apply-remediation` inserts one remediation row per run. |
| `EffectOncePerKey` | A replayed `emit-post-action` rolls the checkout API back once per `effectKey`. |
| `JudgedOncePerRun` | A replayed `verify-healing` counts one verdict per run in the KEDB. |
| `NoPolicyApplyUnderKillSwitch` | No fix applies without a human while the kill switch is on at apply time. |
| `HealingMeansApplied` | Health is HEALING only after a fix applied. |
| `NoRollbackUndoesANewerBreak` | A late `emit-post-action` never rolls back the config of a break that opened after its fix applied: the rollback carries the fence `applyNow` stored on the remediation row, and the checkout API refuses it once a newer fence has deployed. |
| `RunFinishes` | Every run finishes, given weak fairness on the approval timeout. |

An inconclusive verdict leaves health at HEALING on purpose (escalated to a human; `test/workers/verify-pins.test.ts` pins it), so no rule asks HEALING to end.

## When to run

Run both models when a change touches any covered function below, or the shape of the data they share (health, `bursts`, the target's `fence` meta row, `deploys.rolled_back_by`, `verifications`, `remediations`).

## Run

Read every result with the pstack `/statechart` skill. From this folder, run it on each spec with each of its configs and its view:

| Spec | Configs | View |
|---|---|---|
| `BreakResetSaga.tla` | `saga-current.cfg`, `saga-legacy.cfg`, `saga-no_fence.cfg`, `saga-no_settle_guard.cfg`, `saga-no_clear_guard.cfg`, `saga-clear_first_reset.cfg` | `saga-view.mjs` |
| `RemediationReplay.tla` | `replay-current.cfg`, `replay-no_apply_guard.cfg`, `replay-no_rollback_key.cfg`, `replay-no_verify_guard.cfg`, `replay-no_live_approval_check.cfg`, `replay-no_timeout_fairness.cfg`, `replay-unfenced_rollback.cfg`, `replay-unstored_fence.cfg` | `replay-view.mjs` |

Send output to a scratch folder outside the repo. Each run takes a few seconds and stays under 800 states.

Expected results at the sync commit:

| Config | Breaks |
|---|---|
| `saga-current` | nothing |
| `saga-legacy` (the code before the fence: unfenced deploys, reset restores then clears) | all four; `SettledIncidentMeansBroken` is the leftover race: a break overtaken by a reset and a newer break restores v1 under the newer incident |
| `saga-no_fence` | `BrokenMeansIncidentOpen`, `SettledIncidentMeansBroken`, `EndsConsistent` |
| `saga-no_settle_guard` | `BrokenMeansIncidentOpen`, `SettledBrokenMeansIncidentOpen`, `EndsConsistent`: an overtaken break's `settleBreak(burst, null)` resolves the newer incident |
| `saga-no_clear_guard` | `BrokenMeansIncidentOpen`, `SettledBrokenMeansIncidentOpen`, `EndsConsistent`: a break opens inside the reset, the fence refuses the reset's v1, and the reset still resolves the break's incident |
| `saga-clear_first_reset` (the reset before it took its fence first) | only `BrokenMeansIncidentOpen` (the reset window) |
| `replay-current` | nothing |
| `replay-no_apply_guard` | `AppliedOncePerRun` |
| `replay-no_rollback_key` | `EffectOncePerKey` |
| `replay-no_verify_guard` | `JudgedOncePerRun` |
| `replay-no_live_approval_check` | `NoPolicyApplyUnderKillSwitch` |
| `replay-no_timeout_fairness` | `RunFinishes`: the run waits for a human forever |
| `replay-unfenced_rollback` (the checkout API ignores the rollback's fence) | `NoRollbackUndoesANewerBreak`: the fix applies, a reset and a newer break replace the incident, then the rollback lands and undoes the newer break |
| `replay-unstored_fence` (the rollback reads the current burst instead of the one stored at apply) | `NoRollbackUndoesANewerBreak`, by the same 4 steps: the late rollback carries the newer break's fence, so the checkout API accepts it |

Any other result means the code or the model changed. The variants are how you know the check can still fail: if a variant stops failing, the model lost the guard it was meant to remove.

## Real bug or modeling error

Replay the counterexample against the real code, one step per action, as a workers test that wraps `TargetApi` (see "keeps a newer break's config when a break that a reset overtook settles late" and "leaves a break that opens inside a reset in place" in `test/workers/real-app.test.ts`). If the code does not misbehave, the model is wrong: fix the model. If it does, report the path in the code's words and leave product code alone unless asked.

## Coverage

| Model action | Code |
|---|---|
| `OpenIncident` | `openIncident` in `src/triage/incident.ts`, via `MyDurableObject.chaos` |
| `DeployBroken`, `TargetFails`, `Restore` | `serviceTarget(...).break` and `restore` in `src/remediation/service-target.ts`; `TargetObject.deploy` and its fence in `target/src/object.ts` |
| `SettleBreak`, `SettleUnavailable` | `settleBreak` in `src/triage/incident.ts` (the `Owns` guard is its health and burst check) |
| `ReserveFence`, `ResetRestore`, `ClearIncidents`, `OvertakenReset` | `serviceTarget(...).reset`; `MyDurableObject.reserveReset`; `clearIncidents` and its fence check in `src/triage/incident.ts`, via `MyDurableObject.reset` |
| `DecideApproval`, `ReceiveAnswer`, `ApprovalTimesOut` | `RemediationWorkflow.run` and `awaitApproval` in `src/remediation/workflow.ts`; `decideNow` in `src/remediation/guard.ts` |
| `ApplyRemediation` | `applyNow` and `checkApply` in `src/remediation/guard.ts` |
| `PerformRollback` | the `emit-post-action` step; `serviceTarget(...).perform`; `TargetObject.rollback` and its fence in `target/src/object.ts`; the `fence` that `applyNow` in `src/remediation/guard.ts` stores on the `remediations` row |
| `ResetThenNewerBreak` | `/api/reset` then `/api/chaos/bad_config_deploy`, as the break/reset model checks them |
| `ObserveHealing`, `VerifyHealing` | `observe` and `verify-healing` in `src/remediation/workflow.ts`; `verifyNow` in `src/remediation/kedb.ts` |

Left out: the simulated target (no shared config), more than two breaks or one reset, a Worker that dies mid-saga (that leaves the config broken until the next reset), restores that fail silently (`restore` swallows errors), the stabilization sleeps, the KEDB lookup and diagnosis steps, and more than one reset during a run.

**Sync commit:** `c0a2244`. The models describe the code at that commit. After a change to a covered function, reread it, update the model and the expected results, rerun every config, then move the sync commit to the commit you checked.
