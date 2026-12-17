----------------------------- MODULE Codebase -----------------------------
EXTENDS Naturals, FiniteSets

\* Single target. The two authors have each saved a first write on Root.
\* A proposal id is renamed by change and tip generation. No ordering is used.
Changes == 1..2
Ids == 1..4
Id(c, g) == c + 2 * (g - 1)
Ref(r, g) == [rev |-> r, gen |-> g]
Root == Ref(0, 0)
Blank == [change |-> 0, base |-> Root, tip |-> Root, state |-> "absent",
          landed |-> Root, lander |-> "none"]
NoRequest == [id |-> 0, expected |-> Root]
NoReply == [id |-> 0, expected |-> Root, actor |-> "none", prior |-> Root,
            state |-> "none", result |-> "none", retry |-> FALSE]

VARIABLES head, change, proposal, online, lost, reply
db == <<head, change, proposal>>
vars == <<db, online, lost, reply>>

Init ==
    /\ head = Root
    /\ change = [c \in Changes |-> [base |-> Root, tip |-> Ref(c, 1),
                                     state |-> "open", id |-> 0]]
    /\ proposal = [i \in Ids |-> Blank]
    /\ online = TRUE
    /\ lost = NoRequest
    /\ reply = NoReply

\* Project successful fresh writes only. A plain write keeps its base.
\* An explicit onto=current head can rebase the losing change.
Write(c, base, rev) ==
    LET x == change[c] IN
    /\ x.state # "merged" /\ x.tip.gen = 1
    /\ change' = [change EXCEPT ![c] = [base |-> base, tip |-> Ref(rev, 2),
                                        state |-> "open", id |-> 0]]
    /\ proposal' = IF x.state = "proposed"
                    THEN [proposal EXCEPT ![x.id].state = "superseded"]
                    ELSE proposal
    /\ UNCHANGED <<head, online, lost, reply>>

Propose(c) ==
    LET x == change[c]
        i == Id(c, x.tip.gen)
    IN  /\ x.state = "open"
        /\ proposal' = [proposal EXCEPT ![i] = [Blank EXCEPT
                !.change = c, !.base = x.base, !.tip = x.tip, !.state = "pending"]]
        /\ change' = [change EXCEPT ![c].state = "proposed", ![c].id = i]
        /\ UNCHANGED <<head, online, lost, reply>>

\* Match the order of the role, proposal state, expected and base checks.
Decide(p, actor, expected) ==
    IF actor # "owner" THEN "forbidden" ELSE
      CASE p.state = "superseded" -> "stale"
      [] p.state = "accepted" ->
            IF head = p.landed /\ expected = p.base THEN "ok" ELSE "stale"
      [] OTHER -> IF head # expected THEN "moved"
                  ELSE IF head # p.base THEN "stale" ELSE "ok"

Land(i, actor, expected, retry) ==
    LET p == proposal[i]
        result == Decide(p, actor, expected)
        next == Ref(p.tip.rev, head.gen + 1)
    IN  /\ reply' = [id |-> i, actor |-> actor, expected |-> expected,
                     prior |-> head, state |-> p.state, result |-> result, retry |-> retry]
        /\ IF result = "ok" /\ p.state = "pending"
           THEN /\ head' = next
                /\ change' = [change EXCEPT ![p.change].state = "merged"]
                /\ proposal' = [proposal EXCEPT ![i].state = "accepted",
                                ![i].landed = next, ![i].lander = actor]
           ELSE UNCHANGED db
        /\ UNCHANGED <<online, lost>>

\* Include requests wrong in just one component, even for equal tree digests.
Calls ==
    \E i \in Ids :
        LET p == proposal[i] IN
        /\ p.state # "absent"
        /\ \E actor \in {"owner", "agent"},
               e \in {head, p.base, Ref(p.base.rev, p.base.gen + 1),
                      Ref((p.base.rev + 1) % 3, p.base.gen)} :
               Land(i, actor, e, FALSE)

\* A committed landing may lose its reply and close. Only the original
\* request survives at the client. Other work can precede its fresh call.
LoseAndClose ==
    /\ lost.id = 0 /\ reply.state = "pending" /\ reply.result = "ok"
    /\ lost' = [id |-> reply.id, expected |-> reply.expected]
    /\ online' = FALSE /\ reply' = NoReply
    /\ UNCHANGED db

Consume ==
    /\ lost' = IF reply.retry THEN NoRequest ELSE lost
    /\ reply' = NoReply
    /\ UNCHANGED <<db, online>>

RestartStep ==
    /\ online' = ~online
    /\ UNCHANGED <<db, lost, reply>>

Next ==
    IF ~online THEN RestartStep
    ELSE IF reply.id # 0 THEN Consume \/ LoseAndClose
    ELSE \/ RestartStep
         \/ \E c \in Changes :
               Propose(c) \/ (\E b \in {head, change[c].base}, r \in 0..2 : Write(c, b, r))
         \/ Calls
         \/ /\ lost.id # 0
            /\ Land(lost.id, "owner", lost.expected, TRUE)

Spec == Init /\ [][Next]_vars

Accepted == {i \in Ids : proposal[i].state = "accepted"}
\* Every head step has one owner receipt, chained back to the initial ref.
History ==
    /\ Cardinality(Accepted) = head.gen
    /\ IF head.gen = 0 THEN head = Root
       ELSE \E i \in Accepted : proposal[i].landed = head
    /\ \A i \in Accepted :
        LET p == proposal[i] IN
        /\ p.lander = "owner"
        /\ p.landed = Ref(p.tip.rev, p.base.gen + 1)
        /\ p.base = Root \/ (\E j \in Accepted : proposal[j].landed = p.base)
        /\ \A j \in Accepted \ {i} : proposal[j].base # p.base

Links ==
    /\ \A c \in Changes :
        LET x == change[c] IN
        IF x.state = "open" THEN x.id = 0
        ELSE /\ x.id = Id(c, x.tip.gen)
             /\ proposal[x.id].state = IF x.state = "merged" THEN "accepted" ELSE "pending"
    /\ \A i \in Ids :
        LET p == proposal[i] IN
        IF p.state = "absent" THEN p = Blank
        ELSE LET x == change[p.change] IN
             /\ i = Id(p.change, p.tip.gen)
             /\ p.state = "accepted" \/ (p.lander = "none" /\ p.landed = Root)
             /\ IF p.state = "superseded" THEN x.tip.gen > p.tip.gen /\ x.id # i
                ELSE /\ x.id = i /\ x.base = p.base /\ x.tip = p.tip
                     /\ x.state = IF p.state = "pending" THEN "proposed" ELSE "merged"

\* Check returned outcomes independently of the transition's decision order.
Responses ==
    /\ lost.id = 0 \/ (lost.id \in Accepted /\ lost.expected = proposal[lost.id].base)
    /\ IF reply.id = 0 THEN TRUE ELSE
        LET p == proposal[reply.id]
            permitted == /\ reply.actor = "owner" /\ reply.expected = p.base
                         /\ \/ reply.state = "pending" /\ reply.prior = p.base
                            \/ reply.state = "accepted" /\ reply.prior = p.landed
        IN  /\ (reply.result = "ok") = permitted
            /\ (reply.result = "forbidden") = (reply.actor # "owner")
            /\ (reply.result = "moved") = (reply.actor = "owner" /\ reply.state = "pending"
                                           /\ reply.prior # reply.expected)
            /\ IF permitted THEN p.state = "accepted" /\ p.landed = head ELSE head = reply.prior
            /\ reply.retry => (reply.state = "accepted" /\ (reply.result = "ok") = (head = p.landed))

\* Only a first successful landing may move the head. All database rows
\* survive close/reopen, rejected calls, accepted retries and reply delivery.
Preserve ==
    /\ (online' # online \/ reply.id # 0 \/
        (reply'.id # 0 /\ (reply'.state # "pending" \/ reply'.result # "ok"))) => UNCHANGED db
    /\ head' # head => (reply'.state = "pending" /\ reply'.result = "ok")
    /\ \A i \in Accepted : proposal'[i] = proposal[i]
Persistence == [][Preserve]_vars
=============================================================================
