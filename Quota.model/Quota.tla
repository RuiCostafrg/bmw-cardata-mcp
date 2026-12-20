---- MODULE Quota ----
EXTENDS Naturals
CONSTANT Limit
VARIABLES used, sent, throttled, denied

\* synth: sent counts real sends independently of the local quota counter.
Init == /\ used = 0 /\ sent = 0 /\ throttled = FALSE /\ denied = FALSE

\* src: if (used >= Limit) return false;
\* src: used++;
\* synth: a retry takes exactly the same transition as an initial request.
Attempt ==
    IF used >= Limit
    THEN /\ denied' = TRUE /\ UNCHANGED <<used, sent, throttled>>
    ELSE /\ used' = used + 1 /\ sent' = sent + 1
         /\ denied' = FALSE /\ UNCHANGED throttled

\* src: public void Exhaust() => used = Limit;
\* synth: a 429 can arrive after any successful reservation.
Throttle == /\ sent > 0 /\ used' = Limit /\ throttled' = TRUE
            /\ UNCHANGED <<sent, denied>>

\* src: if (today > day)
\* src: used = 0;
\* synth: collapse later UTC dates to the start of the next accounting period.
NewDay == /\ used' = 0 /\ sent' = 0 /\ throttled' = FALSE /\ denied' = FALSE
Next == Attempt \/ Throttle \/ NewDay
====
