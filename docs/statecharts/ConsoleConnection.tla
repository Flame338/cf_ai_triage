---- MODULE ConsoleConnection ----
EXTENDS Naturals

CONSTANTS MaxBackoff

VARIABLES phase, connection, socket, timer, backoff

vars == <<phase, connection, socket, timer, backoff>>

Init ==
    /\ phase = "loading"
    /\ connection = "connecting"
    /\ socket = "none"
    /\ timer = FALSE
    /\ backoff = 0

Connect ==
    /\ timer' = FALSE
    /\ IF socket \in {"connecting", "open"}
       THEN UNCHANGED <<socket, connection>>
       ELSE /\ socket' = "connecting"
            /\ connection' = "connecting"

StateLoads ==
    /\ phase = "loading"
    /\ phase' = "started"
    /\ Connect
    /\ UNCHANGED backoff

SocketOpens ==
    /\ socket = "connecting"
    /\ socket' = "open"
    /\ connection' = "open"
    /\ backoff' = 0
    /\ UNCHANGED <<phase, timer>>

SocketCloses ==
    /\ socket \in {"connecting", "open"}
    /\ socket' = "none"
    /\ connection' = "closed"
    /\ IF timer
       THEN UNCHANGED <<timer, backoff>>
       ELSE /\ timer' = TRUE
            /\ backoff' = IF backoff < MaxBackoff THEN backoff + 1 ELSE backoff
    /\ UNCHANGED phase

TimerFires ==
    /\ timer
    /\ Connect
    /\ UNCHANGED <<phase, backoff>>

Recover ==
    /\ phase = "started"
    /\ connection # "open"
    /\ backoff' = 0
    /\ Connect
    /\ UNCHANGED phase

Next == StateLoads \/ SocketOpens \/ SocketCloses \/ TimerFires \/ Recover

Spec == Init /\ [][Next]_vars /\ WF_vars(StateLoads) /\ WF_vars(TimerFires)

OpenMeansSocketOpen == (connection = "open") <=> (socket = "open")

ClosedMeansRetryPending == connection = "closed" => (socket = "none" /\ timer)

ClosedRetries == (connection = "closed") ~> (connection # "closed")

====
