---- MODULE KedbLifecycle ----
EXTENDS Naturals

CONSTANTS MaxVerified

VARIABLES entry, verified, postmortem

vars == <<entry, verified, postmortem>>

Init ==
    /\ entry = "absent"
    /\ verified = 0
    /\ postmortem = FALSE

SlowPathVerified ==
    /\ entry \in {"absent", "active"}
    /\ verified < MaxVerified
    /\ entry' = "active"
    /\ verified' = verified + 1
    /\ postmortem' = TRUE

FastPathVerified ==
    /\ entry = "active"
    /\ verified < MaxVerified
    /\ verified' = verified + 1
    /\ postmortem' = TRUE
    /\ UNCHANGED entry

FastPathFailed ==
    /\ entry = "active"
    /\ entry' = "demoted"
    /\ UNCHANGED <<verified, postmortem>>

ForgetPostmortem ==
    /\ postmortem
    /\ postmortem' = FALSE
    /\ UNCHANGED <<entry, verified>>

ForgetKnownErrors ==
    /\ entry # "absent"
    /\ entry' = "absent"
    /\ verified' = 0
    /\ UNCHANGED postmortem

Next == SlowPathVerified \/ FastPathVerified \/ FastPathFailed \/ ForgetPostmortem \/ ForgetKnownErrors

Spec == Init /\ [][Next]_vars

EntryComesFromAVerifiedFix == entry # "absent" => verified > 0

====
