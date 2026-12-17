import Std

/-! Hub recovery at the Places boundary. A publication consults the receipt
    after uncertainty. A saved upgrade goes back to the host unchanged. -/
namespace Hub

-- Valid 16-byte operation ids, tree digests and published results are opaque.
structure Build where
  operation : Nat
  digest : Nat
  deriving DecidableEq

inductive Decision where
  | denied | conflict | busy
  | ticket (operation : Nat)
  deriving DecidableEq

structure Queue where
  reserved : Nat → Option Nat
  pending : Bool
  scheduled : List Build

-- publication.hirsel:103-131. The log records new AfterCommit triggers.
def publish (q : Queue) (admin : Bool) (b : Build) : Queue × Decision :=
  if !admin then (q, .denied)
  else match q.reserved b.operation with
  | some d =>
    if d ≠ b.digest then (q, .conflict) else (q, .ticket b.operation)
  | none =>
    if q.pending then (q, .busy)
    else
      let next := { q with
        reserved := fun op => if op = b.operation then some b.digest else q.reserved op
        pending := true
        scheduled := b :: q.scheduled }
      (next, .ticket b.operation)

/-- Any successful submission, including a retry of an older ticket, leaves
    a reservation that takes precedence over the pending-build check. -/
theorem reserved_after_success {q t : Queue} {admin : Bool} {b : Build} {ticket : Nat}
    (ok : publish q admin b = (t, .ticket ticket)) :
    admin = true ∧ ticket = b.operation ∧
    ∀ busy, let u := { t with pending := busy }
    publish u true b = (u, .ticket ticket) ∧
    (∀ d, d ≠ b.digest → publish u true { b with digest := d } = (u, .conflict)) ∧
    publish u false b = (u, .denied) := by
  have kept : admin = true ∧ ticket = b.operation ∧ t.reserved b.operation = some b.digest := by
    unfold publish at ok
    repeat' split at ok
    all_goals cases ok
    all_goals simp_all
  obtain ⟨auth, name, row⟩ := kept
  refine ⟨auth, name, fun busy => ?_⟩
  refine ⟨by simp [publish, row, name], ?_, by simp [publish]⟩
  intro d diff
  simp [publish, row, Ne.symm diff]

inductive Answer where
  | published (result : Nat)
  | gone | inDoubt | unavailable | refused
  deriving DecidableEq

inductive Call where
  | submit (build : Build)
  | read (operation : Nat)
  deriving DecidableEq

-- publication.hirsel:163-203, after the publisher grant and trigger boundary.
def hostReceipt : Answer → Answer
  | .gone => .inDoubt
  | other => other

def admitBuild (b : Build) (first : Answer) (read : Nat → Answer) : List Call × Answer :=
  match first with
  | .inDoubt | .unavailable =>
    ([.submit b, .read b.operation], hostReceipt (read b.operation))
  | other => ([.submit b], other)

/-- The only possible success after a lost reply comes from the original
    ticket. A missing receipt cannot turn uncertainty into a definitive loss. -/
theorem recovery (b : Build) (first : Answer) (read : Nat → Answer)
    (lost : first = .inDoubt ∨ first = .unavailable) :
    (admitBuild b first read).1 = [.submit b, .read b.operation] ∧
    (∀ r, (admitBuild b first read).2 = .published r ↔ read b.operation = .published r) ∧
    (read b.operation = .gone → (admitBuild b first read).2 = .inDoubt) := by
  rcases lost with rfl | rfl <;> cases h : read b.operation <;> simp [admitBuild, h, hostReceipt]

example : admitBuild ⟨29, 70⟩ .unavailable (fun i => if i = 29 then .published 41 else .gone) =
    ([.submit ⟨29, 70⟩, .read 29], .published 41) := by decide

-- lifecycle.hirsel:206-263. The saved input includes all host arguments.
structure Intent where
  key : Nat
  expected : Nat
  activation : Nat
  template : Nat
  fates : Nat
  deriving DecidableEq

structure Upgrade where
  intent : Intent
  requestId : List UInt8
  deriving DecidableEq

structure Observation where
  revision : Nat
  child : Option (Nat × Nat)  -- key and place
  activation : Option Nat
  active : Bool

-- Fingerprinting abstracts encoding and the truncated hash. No injectivity.
def prepare (fingerprint : Intent → List UInt8) (explicitFates : Nat → Bool)
    (key template fates : Nat) (seen : Observation) : Option Upgrade :=
  if !explicitFates fates then none
  else match seen.child, seen.activation with
  | some (listed, place), some activation =>
    if !seen.active || listed != key then none
    else
      let intent : Intent := ⟨key, place, activation, template, fates⟩
      some ⟨intent, fingerprint intent⟩
  | _, _ => none

-- The second component is the request sent to Places, before any reply.
def beginMove (explicitFates : Nat → Bool) (revision nonce : Nat) (u : Upgrade) :
    Nat × Option Upgrade :=
  if !explicitFates u.intent.fates || u.requestId.length != 16 then (revision, none)
  else (nonce, some u)

def canInstall (revision expected : Nat) : Bool := revision == expected

/-- After successful preparation a valid saved request crosses the boundary
    with the observed predecessor even on retry. A fresh nonce invalidates
    the install observation, independently of the host's eventual answer. -/
theorem prepared_retry {fingerprint : Intent → List UInt8} {explicitFates : Nat → Bool}
    {key template fates : Nat} {seen : Observation} {u : Upgrade}
    (prepared : prepare fingerprint explicitFates key template fates seen = some u)
    (width : ∀ i, (fingerprint i).length = 16)
    (nonce restart next : Nat) (fresh : nonce ≠ seen.revision) :
    seen.child = some (key, u.intent.expected) ∧ seen.activation = some u.intent.activation ∧
    seen.active = true ∧ u.intent.key = key ∧ u.intent.template = template ∧
    u.intent.fates = fates ∧ u.requestId = fingerprint u.intent ∧
    beginMove explicitFates seen.revision nonce u = (nonce, some u) ∧
    canInstall (beginMove explicitFates seen.revision nonce u).1 seen.revision = false ∧
    beginMove explicitFates restart next u = (next, some u) := by
  unfold prepare at prepared
  repeat' split at prepared
  all_goals try contradiction
  rename_i hFates _ _ listed place activation hChild hAct valid
  simp at hFates valid
  obtain ⟨active, same⟩ := valid
  cases prepared
  subst listed
  simp [hChild, hAct, active, beginMove, hFates, width, canInstall, fresh]

end Hub
