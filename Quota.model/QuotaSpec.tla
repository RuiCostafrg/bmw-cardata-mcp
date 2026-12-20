---- MODULE QuotaSpec ----
EXTENDS Naturals
CONSTANT Limit
VARIABLES used, sent, throttled, denied

DailyBound == sent <= Limit
NoEarlyDenial == denied => (throttled \/ sent = Limit)
ExactAccounting == used = (IF throttled THEN Limit ELSE sent)
StopAfterThrottle == [][(throttled /\ throttled') => sent' = sent]_<<used, sent, throttled, denied>>
====
