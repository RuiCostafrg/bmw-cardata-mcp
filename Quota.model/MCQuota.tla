---- MODULE MCQuota ----
EXTENDS Quota
Intent == INSTANCE QuotaSpec
DailyBound == Intent!DailyBound
ExactAccounting == Intent!ExactAccounting
NoEarlyDenial == Intent!NoEarlyDenial
StopAfterThrottle == Intent!StopAfterThrottle
====
