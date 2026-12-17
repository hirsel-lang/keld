----------------------------- MODULE Allowance -----------------------------
EXTENDS Naturals, FiniteSets

\* The Accounts owner serializes valid commands against the durable ledger.
\* A client may retain a reviewed Allow(model 2, one call) across any step.
MaxGen == 4
Models == {1, 2}
Tags == 1..3
Quota(m) == IF m = 1 THEN 2 ELSE 1
Empty == [gen |-> 0, model |-> 1, mode |-> "off", limit |-> 0,
          used |-> 0, attempts |-> {}]
Event(kind, gen, model, tag, result) ==
    [kind |-> kind, gen |-> gen, model |-> model, tag |-> tag, result |-> result]
Idle == Event("idle", 0, 0, 0, "none")
NoReview == [gen |-> MaxGen + 1, used |-> 0]

VARIABLES row, review, event
vars == <<row, review, event>>
Init == row = Empty /\ review = NoReview /\ event = Idle

Review ==
    /\ review' = [gen |-> row.gen, used |-> row.used]
    /\ event' = Event("review", row.gen, 2, 0, "ok")
    /\ UNCHANGED row

Edit(kind, expected, m) ==
    LET ok == /\ expected = row.gen
              /\ (kind # "pause" \/ row.mode = "enabled")
              /\ (kind # "resume" \/ row.mode = "paused")
        updated == CASE kind \in {"allow", "confirm"} ->
                            [Empty EXCEPT !.model = m, !.limit = Quota(m), !.mode = "enabled"]
                     [] kind = "pause" -> [row EXCEPT !.mode = "paused"]
                     [] kind = "resume" -> [row EXCEPT !.mode = "enabled"]
                     [] kind = "disconnect" -> [Empty EXCEPT !.model = row.model]
    IN  /\ row.gen < MaxGen \/ expected # row.gen
        /\ row' = IF ok THEN [updated EXCEPT !.gen = row.gen + 1] ELSE row
        /\ event' = Event(kind, expected, m, 0, IF ok THEN "ok" ELSE "conflict")
        /\ UNCHANGED review

Claim(g, m, t) ==
    LET result == IF g # row.gen \/ m # row.model THEN "conflict"
                  ELSE IF row.mode # "enabled" THEN "disabled"
                  ELSE IF t \in row.attempts THEN "duplicate"
                  ELSE IF row.used >= row.limit THEN "exhausted"
                  ELSE "ok"
    IN  /\ row' = IF result = "ok"
                  THEN [row EXCEPT !.attempts = @ \cup {t}, !.used = @ + 1]
                  ELSE row
        /\ event' = Event("claim", g, m, t, result)
        /\ UNCHANGED review

Next ==
    IF event # Idle THEN event' = Idle /\ UNCHANGED <<row, review>>
    ELSE \/ Review
         \/ review # NoReview /\ Edit("confirm", review.gen, 2)
         \/ \E m \in Models : Edit("allow", row.gen, m)
         \/ \E k \in {"pause", "resume", "disconnect"} : Edit(k, row.gen, row.model)
         \/ \E g \in 0..row.gen, m \in Models, t \in Tags : Claim(g, m, t)

Spec == Init /\ [][Next]_vars

Ledger ==
    /\ row.gen \in 0..MaxGen /\ row.model \in Models
    /\ row.attempts \subseteq Tags /\ row.used = Cardinality(row.attempts)
    /\ row.used <= row.limit
    /\ IF row.mode = "off" THEN row.limit = 0
       ELSE row.mode \in {"enabled", "paused"} /\ row.limit = Quota(row.model)

\* Check both directions. In particular, usage between review and confirm
\* cannot invalidate the expected generation. A second confirm must conflict.
EditContract(e) ==
    LET valid == /\ e.gen = row.gen
                 /\ CASE e.kind = "pause" -> row.mode = "enabled"
                      [] e.kind = "resume" -> row.mode = "paused"
                      [] OTHER -> TRUE
    IN  /\ e.kind = "confirm" => e.gen = review.gen /\ e.model = 2
        /\ IF ~valid THEN e.result = "conflict" /\ UNCHANGED row
           ELSE /\ e.result = "ok" /\ row'.gen = row.gen + 1
                /\ CASE e.kind \in {"allow", "confirm"} ->
                        row'.mode = "enabled" /\ row'.model = e.model /\ row'.used = 0
                     [] e.kind = "disconnect" ->
                        row'.mode = "off" /\ row'.model = row.model
                     [] OTHER ->
                        /\ row'.mode = IF e.kind = "pause" THEN "paused" ELSE "enabled"
                        /\ row'.model = row.model /\ row'.attempts = row.attempts

ClaimContract(e) ==
    LET current == e.gen = row.gen /\ e.model = row.model
        active == current /\ row.mode = "enabled"
        fresh == active /\ e.tag \notin row.attempts
    IN  /\ (e.result = "conflict") = ~current
        /\ (e.result = "disabled") = (current /\ ~active)
        /\ (e.result = "duplicate") = (active /\ ~fresh)
        /\ (e.result = "exhausted") = (fresh /\ row.used = row.limit)
        /\ (e.result = "ok") = (fresh /\ row.used < row.limit)
        /\ IF e.result # "ok" THEN UNCHANGED row
           ELSE /\ UNCHANGED <<row.gen, row.model, row.mode, row.limit>>
                /\ row'.used = row.used + 1 /\ row'.attempts = row.attempts \cup {e.tag}

CheckStep ==
    IF event'.kind = "review"
    THEN UNCHANGED row /\ review' = [gen |-> row.gen, used |-> row.used]
    ELSE /\ UNCHANGED review
         /\ CASE event' = Idle -> UNCHANGED row
              [] event'.kind = "claim" -> ClaimContract(event')
              [] OTHER -> EditContract(event')
Contract == [][CheckStep]_vars
=============================================================================
