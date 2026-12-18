---- MODULE KedbFallback ----
EXTENDS Naturals, FiniteSets

CONSTANTS Budget, MaxCrashes

VARIABLES phase, entry, prior, applied, failedCount, reversible, aiAnswers, compensated, crashes

vars == <<phase, entry, prior, applied, failedCount, reversible, aiAnswers, compensated, crashes>>

Terminal == {"healed", "escalated"}

Disruptions == prior + Cardinality(applied)

Init ==
    /\ phase = "fast_apply"
    /\ entry = "active"
    /\ prior \in 0..(Budget - 1)
    /\ applied = {}
    /\ failedCount = 0
    /\ reversible \in BOOLEAN
    /\ aiAnswers \in BOOLEAN
    /\ compensated = FALSE
    /\ crashes = 0

Apply(key, next) ==
    /\ applied' = applied \cup {key}
    /\ phase' = next

FastPathApplies ==
    /\ phase = "fast_apply"
    /\ Apply("first", "fast_verify")
    /\ UNCHANGED <<entry, prior, failedCount, reversible, aiAnswers, compensated, crashes>>

FastPathVerified ==
    /\ phase = "fast_verify"
    /\ phase' = "healed"
    /\ UNCHANGED <<entry, prior, applied, failedCount, reversible, aiAnswers, compensated, crashes>>

FastPathFails ==
    /\ phase = "fast_verify"
    /\ entry' = "demoted"
    /\ failedCount' = 1
    /\ phase' = "plan"
    /\ UNCHANGED <<prior, applied, reversible, aiAnswers, compensated, crashes>>

FallBack ==
    /\ phase = "plan"
    /\ Disruptions < Budget
    /\ phase' = IF reversible THEN "compensate" ELSE "slow_diagnose"
    /\ UNCHANGED <<entry, prior, applied, failedCount, reversible, aiAnswers, compensated, crashes>>

BudgetSpent ==
    /\ phase = "plan"
    /\ Disruptions >= Budget
    /\ phase' = "escalated"
    /\ UNCHANGED <<entry, prior, applied, failedCount, reversible, aiAnswers, compensated, crashes>>

Compensate ==
    /\ phase = "compensate"
    /\ compensated' = TRUE
    /\ phase' = "slow_diagnose"
    /\ UNCHANGED <<entry, prior, applied, failedCount, reversible, aiAnswers, crashes>>

SlowPathProposes ==
    /\ phase = "slow_diagnose"
    /\ aiAnswers
    /\ phase' = "slow_apply"
    /\ UNCHANGED <<entry, prior, applied, failedCount, reversible, aiAnswers, compensated, crashes>>

SlowPathNeedsHuman ==
    /\ phase = "slow_diagnose"
    /\ ~aiAnswers
    /\ phase' = "escalated"
    /\ UNCHANGED <<entry, prior, applied, failedCount, reversible, aiAnswers, compensated, crashes>>

SlowPathApplies ==
    /\ phase = "slow_apply"
    /\ Disruptions < Budget \/ "second" \in applied
    /\ Apply("second", "slow_verify")
    /\ UNCHANGED <<entry, prior, failedCount, reversible, aiAnswers, compensated, crashes>>

SlowPathVerified ==
    /\ phase = "slow_verify"
    /\ phase' = "healed"
    /\ UNCHANGED <<entry, prior, applied, failedCount, reversible, aiAnswers, compensated, crashes>>

SlowPathFails ==
    /\ phase = "slow_verify"
    /\ phase' = "escalated"
    /\ UNCHANGED <<entry, prior, applied, failedCount, reversible, aiAnswers, compensated, crashes>>

ReplayApply ==
    /\ crashes < MaxCrashes
    /\ \/ phase = "fast_verify" /\ phase' = "fast_apply"
       \/ phase = "slow_verify" /\ phase' = "slow_apply"
    /\ crashes' = crashes + 1
    /\ UNCHANGED <<entry, prior, applied, failedCount, reversible, aiAnswers, compensated>>

Done ==
    /\ phase \in Terminal
    /\ UNCHANGED vars

Progress ==
    \/ FastPathApplies \/ FastPathVerified \/ FastPathFails
    \/ FallBack \/ BudgetSpent \/ Compensate
    \/ SlowPathProposes \/ SlowPathNeedsHuman
    \/ SlowPathApplies \/ SlowPathVerified \/ SlowPathFails

Next == Progress \/ ReplayApply \/ Done

Spec == Init /\ [][Next]_vars /\ WF_vars(Progress)

AtMostTwoFixes == Cardinality(applied) <= 2

WithinDisruptionBudget == Disruptions <= Budget

DemotedOnce == failedCount <= 1 /\ (failedCount = 1 <=> entry = "demoted")

DemotedEntryNeverReproposed == phase \in {"compensate", "slow_diagnose", "slow_apply", "slow_verify"} => entry = "demoted"

UndoOnlyReversible == compensated => reversible

EveryRunEnds == <>(phase \in Terminal)

====
