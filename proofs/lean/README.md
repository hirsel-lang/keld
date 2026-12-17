# Hirsel OS acceptance proofs

These standalone Lean 4.35.0 files use only the bundled standard library.
From this directory, check each file separately.

```sh
lean -DwarningAsError=true Codebase.lean
lean -DwarningAsError=true Hub.lean
```

## What is proved

- [Codebase](Codebase.lean) models [write, propose and land](../../dev/codebase/lib/codebase.hirsel#L297)
  at `377e063`. By induction over requests and rival commits, `aligned` proves
  that every pending row still describes the current change. The land handler
  relies on this invariant without rechecking the tip. `guarded` derives owner,
  target, predecessor, tip, generation, merged phase and recorded receipt for
  every state-changing approval. `edit_retires` and `superseded_forever` cover
  edits and arbitrary later histories. `lost_reply` proves exact replay leaves
  the whole state unchanged and rejects a different predecessor or moved head.
  The example lands a generation-6 tip at target generation 5.
- [Hub](Hub.lean) models [publication](../../os/hub/publication.hirsel#L103)
  and [upgrade preparation and forwarding](../../os/hub/lifecycle.hirsel#L206).
  It checks reservation reuse versus digest conflict even while busy, receipt-only
  recovery after an uncertain publish, and preserved upgrade arguments across
  restart. Invalidating a prior install observation requires a distinct nonce.

## Scope

These are hand-written transition models. Lean checks the models. Correspondence
to the Hirsel sources, authentication, persistence and host behavior remain
outside the proofs. Codebase projects one existing change, its target and its
proposal rows. Actors are classified by [auth](../../dev/codebase/lib/auth.hirsel#L37).
Calls are atomic with successful storage and edit application. Conflict rows
and content are omitted. Generations assume no overflow. A lost reply discards
the answer after commit and a retry is a fresh call against retained state.

Hub assumes valid publication tickets, encoded trees, and the publisher grant
and trigger boundary for admission. Digests and payloads are opaque. Upgrade
preparation abstracts the fate check and fingerprint function, assuming a
16-byte output without assuming uniqueness. The proofs stop at the host call.
