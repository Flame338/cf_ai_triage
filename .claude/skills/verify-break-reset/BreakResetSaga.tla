---- MODULE BreakResetSaga ----
EXTENDS Naturals

CONSTANTS Breaks, Resets, Variant

ASSUME Variant \in {"current", "legacy", "no_fence", "no_settle_guard", "no_clear_guard", "clear_first_reset"}

VARIABLES health, bursts, config, fence, pc, burst, rfence

vars == <<health, bursts, config, fence, pc, burst, rfence>>

Procs == Breaks \cup Resets

Fenced == Variant \notin {"legacy", "no_fence"}
SettleGuard == Variant # "no_settle_guard"
ClearGuard(r) == Variant = "no_clear_guard" \/ bursts = rfence[r]
ResetShape == CASE Variant = "legacy" -> "restore_first"
                [] Variant = "clear_first_reset" -> "clear_first"
                [] OTHER -> "reserve_first"

Init ==
    /\ health = "HEALTHY"
    /\ bursts = 0
    /\ config = "good"
    /\ fence = 0
    /\ pc = [p \in Procs |-> "start"]
    /\ burst = [b \in Breaks |-> 0]
    /\ rfence = [r \in Resets |-> 0]

Deploy(version, f) ==
    IF Fenced /\ f < fence
    THEN UNCHANGED <<config, fence>>
    ELSE /\ config' = version
         /\ fence' = IF f > fence THEN f ELSE fence

Goto(p, label) == pc' = [pc EXCEPT ![p] = label]

Owns(b) == health = "DEGRADED" /\ bursts = burst[b]

OpenIncident(b) ==
    /\ pc[b] = "start"
    /\ IF health = "HEALTHY"
       THEN /\ bursts' = bursts + 1
            /\ burst' = [burst EXCEPT ![b] = bursts + 1]
            /\ health' = "DEGRADED"
            /\ Goto(b, "deploy")
       ELSE /\ Goto(b, "done")
            /\ UNCHANGED <<health, bursts, burst>>
    /\ UNCHANGED <<config, fence, rfence>>

DeployBroken(b) ==
    /\ pc[b] = "deploy"
    /\ Deploy("broken", burst[b])
    /\ Goto(b, "settle")
    /\ UNCHANGED <<health, bursts, burst, rfence>>

TargetFails(b) ==
    /\ pc[b] = "deploy"
    /\ \/ Deploy("broken", burst[b])
       \/ UNCHANGED <<config, fence>>
    /\ Goto(b, "catch_restore")
    /\ UNCHANGED <<health, bursts, burst, rfence>>

SettleBreak(b) ==
    /\ pc[b] = "settle"
    /\ Goto(b, IF Owns(b) \/ ~SettleGuard THEN "done" ELSE "restore")
    /\ UNCHANGED <<health, bursts, config, fence, burst, rfence>>

Restore(b) ==
    /\ pc[b] \in {"restore", "catch_restore"}
    /\ Deploy("good", burst[b])
    /\ Goto(b, IF pc[b] = "restore" THEN "done" ELSE "catch_settle")
    /\ UNCHANGED <<health, bursts, burst, rfence>>

SettleUnavailable(b) ==
    /\ pc[b] = "catch_settle"
    /\ health' = IF Owns(b) \/ ~SettleGuard THEN "HEALTHY" ELSE health
    /\ Goto(b, "done")
    /\ UNCHANGED <<bursts, config, fence, burst, rfence>>

ClearIncidents(r) ==
    /\ \/ pc[r] = "start" /\ ResetShape = "clear_first"
       \/ pc[r] = "clear" /\ ResetShape = "restore_first"
       \/ pc[r] = "clear" /\ ResetShape = "reserve_first" /\ ClearGuard(r)
    /\ health' = "HEALTHY"
    /\ IF ResetShape = "clear_first"
       THEN /\ bursts' = bursts + 1
            /\ rfence' = [rfence EXCEPT ![r] = bursts + 1]
       ELSE UNCHANGED <<bursts, rfence>>
    /\ Goto(r, IF ResetShape = "clear_first" THEN "restore" ELSE "done")
    /\ UNCHANGED <<config, fence, burst>>

OvertakenReset(r) ==
    /\ pc[r] = "clear"
    /\ ResetShape = "reserve_first"
    /\ ~ClearGuard(r)
    /\ Goto(r, "done")
    /\ UNCHANGED <<health, bursts, config, fence, burst, rfence>>

ReserveFence(r) ==
    /\ pc[r] = "start"
    /\ ResetShape = "reserve_first"
    /\ bursts' = bursts + 1
    /\ rfence' = [rfence EXCEPT ![r] = bursts + 1]
    /\ Goto(r, "restore")
    /\ UNCHANGED <<health, config, fence, burst>>

ResetRestore(r) ==
    /\ \/ pc[r] = "restore" /\ ResetShape # "restore_first"
       \/ pc[r] = "start" /\ ResetShape = "restore_first"
    /\ Deploy("good", rfence[r])
    /\ Goto(r, IF ResetShape = "clear_first" THEN "done" ELSE "clear")
    /\ UNCHANGED <<health, bursts, burst, rfence>>

Finished ==
    /\ \A p \in Procs : pc[p] = "done"
    /\ UNCHANGED vars

BreakStep(b) == OpenIncident(b) \/ DeployBroken(b) \/ TargetFails(b) \/ SettleBreak(b) \/ Restore(b) \/ SettleUnavailable(b)
ResetStep(r) == ReserveFence(r) \/ ResetRestore(r) \/ ClearIncidents(r) \/ OvertakenReset(r)

Next ==
    \/ \E b \in Breaks : BreakStep(b)
    \/ \E r \in Resets : ResetStep(r)
    \/ Finished

Spec ==
    /\ Init
    /\ [][Next]_vars
    /\ \A b \in Breaks : WF_vars(BreakStep(b))
    /\ \A r \in Resets : WF_vars(ResetStep(r))

Quiet == \A p \in Procs : pc[p] \in {"start", "done"}

BrokenMeansIncidentOpen == config = "broken" => health = "DEGRADED"

SettledBrokenMeansIncidentOpen == Quiet => (config = "broken" => health = "DEGRADED")

SettledIncidentMeansBroken == Quiet => (health = "DEGRADED" => config = "broken")

EndsConsistent == <>[](health = "DEGRADED" <=> config = "broken")

====
