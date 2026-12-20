---- MODULE Replay ----
EXTENDS MCQuota, Decisions
Agreement ==
    /\ (IF throttled THEN Throttled[sent + 1] ELSE Regular[sent + 1]) = (used < Limit)
    /\ Tomorrow[sent + 1] = TRUE
====
