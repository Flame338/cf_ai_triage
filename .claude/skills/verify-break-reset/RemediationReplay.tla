---- MODULE RemediationReplay ----
EXTENDS Naturals

CONSTANTS MaxReplays, Variant

ASSUME Variant \in {"current", "no_apply_guard", "no_rollback_key", "no_verify_guard", "no_live_approval_check", "no_timeout_fairness"}

VARIABLES pc, decision, event, approval, health, killSwitch, remediations, appliedBy, killAtApply, rollbacks, keyUsed, observation, verdicts, replays

vars == <<pc, decision, event, approval, health, killSwitch, remediations, appliedBy, killAtApply, rollbacks, keyUsed, observation, verdicts, replays>>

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

Persist(next) ==
    \/ pc' = next /\ replays' = 0
    \/ replays < MaxReplays /\ replays' = replays + 1 /\ UNCHANGED pc

DecideApproval ==
    /\ pc = "decide"
    /\ decision' = IF killSwitch THEN "require_approval" ELSE "auto"
    /\ pc' = IF decision' = "require_approval" THEN "await" ELSE "apply"
    /\ UNCHANGED <<event, approval, health, killSwitch, remediations, appliedBy, killAtApply, rollbacks, keyUsed, observation, verdicts, replays>>

HumanAnswers ==
    /\ pc = "await"
    /\ event = "none"
    /\ event' \in {"approved", "rejected"}
    /\ UNCHANGED <<pc, decision, approval, health, killSwitch, remediations, appliedBy, killAtApply, rollbacks, keyUsed, observation, verdicts, replays>>

ReceiveAnswer ==
    /\ pc = "await"
    /\ event # "none"
    /\ approval' = event
    /\ pc' = IF event = "approved" THEN "apply" ELSE "done"
    /\ UNCHANGED <<decision, event, health, killSwitch, remediations, appliedBy, killAtApply, rollbacks, keyUsed, observation, verdicts, replays>>

ApprovalTimesOut ==
    /\ pc = "await"
    /\ event = "none"
    /\ approval' = "timed_out"
    /\ pc' = "done"
    /\ UNCHANGED <<decision, event, health, killSwitch, remediations, appliedBy, killAtApply, rollbacks, keyUsed, observation, verdicts, replays>>

FlipKillSwitch ==
    /\ pc # "done"
    /\ killSwitch' = ~killSwitch
    /\ UNCHANGED <<pc, decision, event, approval, health, remediations, appliedBy, killAtApply, rollbacks, keyUsed, observation, verdicts, replays>>

Permitted ==
    /\ health # "HEALTHY"
    /\ IF Variant = "no_live_approval_check"
       THEN decision = "auto" \/ approval = "approved"
       ELSE ~killSwitch \/ approval = "approved"

ApplyRemediation ==
    /\ pc = "apply"
    /\ IF Variant # "no_apply_guard" /\ remediations > 0
       THEN /\ Persist("perform")
            /\ UNCHANGED <<health, remediations, appliedBy, killAtApply>>
       ELSE IF Permitted
            THEN /\ remediations' = remediations + 1
                 /\ health' = "HEALING"
                 /\ appliedBy' = IF approval = "approved" THEN "human" ELSE "policy"
                 /\ killAtApply' = killSwitch
                 /\ Persist("perform")
            ELSE /\ Persist("done")
                 /\ UNCHANGED <<health, remediations, appliedBy, killAtApply>>
    /\ UNCHANGED <<decision, event, approval, killSwitch, rollbacks, keyUsed, observation, verdicts>>

PerformRollback ==
    /\ pc = "perform"
    /\ IF Variant # "no_rollback_key" /\ keyUsed
       THEN UNCHANGED rollbacks
       ELSE rollbacks' = rollbacks + 1
    /\ keyUsed' = TRUE
    /\ \/ Persist("observe") /\ UNCHANGED observation
       \/ pc' = "verify" /\ observation' = "unavailable" /\ replays' = 0
    /\ UNCHANGED <<decision, event, approval, health, killSwitch, remediations, appliedBy, killAtApply, verdicts>>

ObserveHealing ==
    /\ pc = "observe"
    /\ observation' \in {"heals", "persists", "silent"}
    /\ pc' = "verify"
    /\ UNCHANGED <<decision, event, approval, health, killSwitch, remediations, appliedBy, killAtApply, rollbacks, keyUsed, verdicts, replays>>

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
    /\ UNCHANGED <<decision, event, approval, killSwitch, remediations, appliedBy, killAtApply, rollbacks, keyUsed, observation>>

Finished ==
    /\ pc = "done"
    /\ UNCHANGED vars

RunStep == DecideApproval \/ ReceiveAnswer \/ ApplyRemediation \/ PerformRollback \/ ObserveHealing \/ VerifyHealing

Next ==
    \/ RunStep
    \/ HumanAnswers
    \/ ApprovalTimesOut
    \/ FlipKillSwitch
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

RunFinishes == <>(pc = "done")

====
