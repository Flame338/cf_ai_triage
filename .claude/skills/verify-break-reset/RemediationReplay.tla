---- MODULE RemediationReplay ----
EXTENDS Naturals

CONSTANTS MaxReplays, Variant

ASSUME Variant \in {"current", "no_apply_guard", "no_rollback_key", "no_verify_guard", "no_live_approval_check", "no_timeout_fairness", "unfenced_rollback", "unstored_fence"}

VARIABLES pc, decision, event, approval, health, killSwitch, remediations, appliedBy, killAtApply, rollbacks, keyUsed, observation, verdicts, replays, bursts, targetFence, runFence, undone

fences == <<bursts, targetFence, runFence, undone>>

vars == <<pc, decision, event, approval, health, killSwitch, remediations, appliedBy, killAtApply, rollbacks, keyUsed, observation, verdicts, replays, fences>>

Init ==
    /\ pc = "decide"
    /\ decision = "none"
    /\ event = "none"
    /\ approval = "none"
    /\ health = "DEGRADED"
    /\ killSwitch \in BOOLEAN
    /\ remediations = 0
    /\ appliedBy = "none"
    /\ killAtApply = FALSE
    /\ rollbacks = 0
    /\ keyUsed = FALSE
    /\ observation = "none"
    /\ verdicts = 0
    /\ replays = 0
    /\ bursts = 1
    /\ targetFence = 1
    /\ runFence = 0
    /\ undone = FALSE

Persist(next) ==
    \/ pc' = next /\ replays' = 0
    \/ replays < MaxReplays /\ replays' = replays + 1 /\ UNCHANGED pc

DecideApproval ==
    /\ pc = "decide"
    /\ decision' = IF killSwitch THEN "require_approval" ELSE "auto"
    /\ pc' = IF decision' = "require_approval" THEN "await" ELSE "apply"
    /\ UNCHANGED <<fences, event, approval, health, killSwitch, remediations, appliedBy, killAtApply, rollbacks, keyUsed, observation, verdicts, replays>>

HumanAnswers ==
    /\ pc = "await"
    /\ event = "none"
    /\ event' \in {"approved", "rejected"}
    /\ UNCHANGED <<fences, pc, decision, approval, health, killSwitch, remediations, appliedBy, killAtApply, rollbacks, keyUsed, observation, verdicts, replays>>

ReceiveAnswer ==
    /\ pc = "await"
    /\ event # "none"
    /\ approval' = event
    /\ pc' = IF event = "approved" THEN "apply" ELSE "done"
    /\ UNCHANGED <<fences, decision, event, health, killSwitch, remediations, appliedBy, killAtApply, rollbacks, keyUsed, observation, verdicts, replays>>

ApprovalTimesOut ==
    /\ pc = "await"
    /\ event = "none"
    /\ approval' = "timed_out"
    /\ pc' = "done"
    /\ UNCHANGED <<fences, decision, event, health, killSwitch, remediations, appliedBy, killAtApply, rollbacks, keyUsed, observation, verdicts, replays>>

FlipKillSwitch ==
    /\ pc # "done"
    /\ killSwitch' = ~killSwitch
    /\ UNCHANGED <<fences, pc, decision, event, approval, health, remediations, appliedBy, killAtApply, rollbacks, keyUsed, observation, verdicts, replays>>

Permitted ==
    /\ health # "HEALTHY"
    /\ IF Variant = "no_live_approval_check"
       THEN decision = "auto" \/ approval = "approved"
       ELSE ~killSwitch \/ approval = "approved"

ApplyRemediation ==
    /\ pc = "apply"
    /\ IF Variant # "no_apply_guard" /\ remediations > 0
       THEN /\ Persist("perform")
            /\ UNCHANGED <<health, remediations, appliedBy, killAtApply, runFence>>
       ELSE IF Permitted
            THEN /\ remediations' = remediations + 1
                 /\ health' = "HEALING"
                 /\ appliedBy' = IF approval = "approved" THEN "human" ELSE "policy"
                 /\ killAtApply' = killSwitch
                 /\ runFence' = bursts
                 /\ Persist("perform")
            ELSE /\ Persist("done")
                 /\ UNCHANGED <<health, remediations, appliedBy, killAtApply, runFence>>
    /\ UNCHANGED <<decision, event, approval, killSwitch, rollbacks, keyUsed, observation, verdicts, bursts, targetFence, undone>>

RollbackFence == IF Variant = "unstored_fence" THEN bursts ELSE runFence

PerformRollback ==
    /\ pc = "perform"
    /\ IF \/ Variant # "no_rollback_key" /\ keyUsed
          \/ Variant # "unfenced_rollback" /\ RollbackFence < targetFence
       THEN UNCHANGED <<rollbacks, keyUsed, undone>>
       ELSE /\ rollbacks' = rollbacks + 1
            /\ keyUsed' = TRUE
            /\ undone' = (undone \/ runFence < bursts)
    /\ \/ Persist("observe") /\ UNCHANGED observation
       \/ pc' = "verify" /\ observation' = "unavailable" /\ replays' = 0
    /\ UNCHANGED <<decision, event, approval, health, killSwitch, remediations, appliedBy, killAtApply, verdicts, bursts, targetFence, runFence>>

ResetThenNewerBreak ==
    /\ pc # "done"
    /\ bursts = 1
    /\ bursts' = 3
    /\ targetFence' = 3
    /\ health' = "DEGRADED"
    /\ UNCHANGED <<pc, decision, event, approval, killSwitch, remediations, appliedBy, killAtApply, rollbacks, keyUsed, observation, verdicts, replays, runFence, undone>>

ObserveHealing ==
    /\ pc = "observe"
    /\ observation' \in {"heals", "persists", "silent"}
    /\ pc' = "verify"
    /\ UNCHANGED <<fences, decision, event, approval, health, killSwitch, remediations, appliedBy, killAtApply, rollbacks, keyUsed, verdicts, replays>>

VerifyHealing ==
    /\ pc = "verify"
    /\ IF Variant # "no_verify_guard" /\ verdicts > 0
       THEN UNCHANGED <<health, verdicts>>
       ELSE /\ verdicts' = verdicts + 1
            /\ health' = CASE health # "HEALING" -> health
                           [] observation = "heals" -> "HEALTHY"
                           [] observation = "persists" -> "DEGRADED"
                           [] OTHER -> health
    /\ Persist("done")
    /\ UNCHANGED <<fences, decision, event, approval, killSwitch, remediations, appliedBy, killAtApply, rollbacks, keyUsed, observation>>

Finished ==
    /\ pc = "done"
    /\ UNCHANGED vars

RunStep == DecideApproval \/ ReceiveAnswer \/ ApplyRemediation \/ PerformRollback \/ ObserveHealing \/ VerifyHealing

Next ==
    \/ RunStep
    \/ HumanAnswers
    \/ ApprovalTimesOut
    \/ FlipKillSwitch
    \/ ResetThenNewerBreak
    \/ Finished

Spec ==
    /\ Init
    /\ [][Next]_vars
    /\ WF_vars(RunStep)
    /\ IF Variant = "no_timeout_fairness" THEN TRUE ELSE WF_vars(ApprovalTimesOut)

AppliedOncePerRun == remediations <= 1

EffectOncePerKey == rollbacks <= 1

JudgedOncePerRun == verdicts <= 1

NoPolicyApplyUnderKillSwitch == appliedBy = "policy" => ~killAtApply

HealingMeansApplied == health = "HEALING" => remediations > 0

NoRollbackUndoesANewerBreak == ~undone

RunFinishes == <>(pc = "done")

====
