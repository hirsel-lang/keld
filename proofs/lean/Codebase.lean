import Std

/-! A projection of dev/codebase/lib/codebase.hirsel for one change and its target.
    Rows are indexed by proposal id. Other changes can advance the shared head.
    A reply may be discarded, leaving the first component of the result intact. -/
namespace Codebase

structure Ref where
  rev : Nat
  generation : Nat
  deriving DecidableEq

inductive Actor where
  | owner
  | agent (subject : Nat)
  | reader
  | unrecognized
  deriving DecidableEq

inductive Phase where
  | openChange
  | proposed (id : Nat)
  | merged (id : Nat)
  deriving DecidableEq

inductive Status where
  | pending
  | superseded
  | accepted (receipt : Ref)
  deriving DecidableEq

structure Proposal where
  target : String
  base : Ref
  tip : Ref
  proposer : Actor
  status : Status
  lander : Option Actor
  deriving DecidableEq

structure State where
  target : String
  head : Ref
  author : Actor
  base : Ref
  tip : Ref
  phase : Phase
  rows : Nat → Option Proposal

inductive Reply where
  | forbidden | missing | wrongTarget | stale | storage
  | moved (current : Ref)
  | competing
  | saved (tip : Ref)
  | proposed (id : Nat)
  | ok (head : Ref)
  deriving DecidableEq

def initial (target : String) (head : Ref) (author : Actor) : State :=
  ⟨target, head, author, head, head, .openChange, fun _ => none⟩

def put (s : State) (id : Nat) (p : Proposal) (i : Nat) : Option Proposal :=
  if i = id then some p else s.rows i

def mayEdit (a author : Actor) : Bool :=
  match a with
  | .owner => true
  | .agent _ => a == author
  | _ => false

def submit (s : State) (a : Actor) (id : Nat) : State :=
  { s with
    phase := .proposed id
    rows := put s id ⟨s.target, s.base, s.tip, a, .pending, none⟩ }

-- The allocator supplies a fresh id. A collision stands for allocation failure.
def propose (s : State) (a : Actor) (expected : Ref) (id : Nat) : State × Reply :=
  if !mayEdit a s.author then (s, .forbidden)
  else if s.tip ≠ expected then (s, .moved s.tip)
  else match s.phase with
    | .merged _ => (s, .stale)
    | .proposed old => (s, .proposed old)
    | .openChange =>
      if s.rows id = none then (submit s a id, .proposed id) else (s, .storage)

structure Write where
  expected : Ref
  onto : Option Ref
  tree : Nat   -- digest after successful application of the edits

def Write.next (w : Write) : Ref := ⟨w.tree, w.expected.generation + 1⟩

def reopen (s : State) (w : Write) : State :=
  { s with phase := .openChange, tip := w.next, base := w.onto.getD s.base }

def supersede (s : State) (w : Write) (id : Nat) (p : Proposal) : State :=
  { reopen s w with rows := put s id { p with status := .superseded } }

def merged (phase : Phase) : Bool := phase matches .merged _

-- A competing write retains a conflict outside this projection.
def write (s : State) (a : Actor) (w : Write) : State × Reply :=
  if !mayEdit a s.author then (s, .forbidden)
  else if merged s.phase then (s, .stale)
  else if s.tip = w.next ∧ w.onto.getD s.base = s.base then (s, .saved w.next)
  else if s.tip ≠ w.expected ∨ w.onto.getD s.head ≠ s.head then (s, .competing)
  else match s.phase with
    | .openChange => (reopen s w, .saved w.next)
    | .proposed id =>
      match s.rows id with
      | none => (s, .missing)
      | some p => (supersede s w id p, .saved w.next)
    | .merged _ => (s, .stale)

structure Land where
  target : String
  expected : Ref
  id : Nat

def advanced (s : State) (p : Proposal) : Ref := ⟨p.tip.rev, s.head.generation + 1⟩

def accept (s : State) (id : Nat) (p : Proposal) (a : Actor) : State :=
  { s with
    head := advanced s p
    phase := .merged id
    rows := put s id { p with status := .accepted (advanced s p), lander := some a } }

-- The head and change lookups are assumed present. No test against the live
-- tip or phase occurs here. The invariant below must justify trusting the row.
def land (s : State) (a : Actor) (l : Land) : State × Reply :=
  if a ≠ .owner then (s, .forbidden)
  else match s.rows l.id with
    | none => (s, .missing)
    | some p =>
      if p.target ≠ l.target then (s, .wrongTarget)
      else match p.status with
        | .superseded => (s, .stale)
        | .accepted r =>
          if s.head = r ∧ l.expected = p.base then (s, .ok s.head) else (s, .stale)
        | .pending =>
          if s.head ≠ l.expected then (s, .moved s.head)
          else if s.head ≠ p.base then (s, .stale)
          else (accept s l.id p a, .ok (advanced s p))

/- The history includes arbitrary requests, including refusals and retries.
   A rival landing may restore identical bytes at a newer generation. -/
inductive Step (s : State) : State → Prop where
  | edit (a w) : Step s (write s a w).1
  | review (a expected id) : Step s (propose s a expected id).1
  | approve (a l) : Step s (land s a l).1
  | rival (rev : Nat) : Step s { s with head := ⟨rev, s.head.generation + 1⟩ }

inductive Reachable : State → Prop where
  | start (target head author) : Reachable (initial target head author)
  | next {s t} : Reachable s → Step s t → Reachable t

def Aligned (s : State) : Prop :=
  ∀ i p, s.rows i = some p → p.status = .pending →
    s.phase = .proposed i ∧ p.target = s.target ∧ p.base = s.base ∧ p.tip = s.tip

private theorem aligned_submit {s : State} (h : Aligned s) (a id)
    (openPhase : s.phase = .openChange) : Aligned (submit s a id) := by
  intro i p row pending
  by_cases eq : i = id
  · subst i
    simp [submit, put] at row
    subst p
    simp [submit]
  · simp [submit, put, eq] at row
    have := (h i p row pending).1
    simp [openPhase] at this

private theorem aligned_reopen {s : State} (h : Aligned s) (w)
    (openPhase : s.phase = .openChange) : Aligned (reopen s w) := by
  intro i p row pending
  have := (h i p row pending).1
  simp [openPhase] at this

-- Both a real edit and a fresh approval retire the sole possible pending row.
private theorem retire {s t : State} (h : Aligned s) (id : Nat) (q : Proposal)
    (phase : s.phase = .proposed id) (rows : t.rows = put s id q)
    (retired : q.status ≠ .pending) : Aligned t := by
  intro i p row pending
  rw [rows] at row
  by_cases eq : i = id
  · simp [put, eq] at row
    subst p
    exact (retired pending).elim
  · simp [put, eq] at row
    have := (h i p row pending).1
    exact (eq (Phase.proposed.inj (this.symm.trans phase))).elim

theorem aligned_step {s t : State} (h : Aligned s) (step : Step s t) : Aligned t := by
  cases step with
  | rival => exact h
  | review a expected id =>
    unfold propose
    repeat' split
    all_goals try exact h
    exact aligned_submit h a id (by assumption)
  | edit a w =>
    unfold write
    repeat' split
    all_goals try exact h
    · exact aligned_reopen h w (by assumption)
    · rename_i id phase _ p _
      exact retire h id { p with status := .superseded } phase rfl (by simp)
  | approve a l =>
    unfold land
    repeat' split
    all_goals try exact h
    rename_i p row _ _ pending _ _
    exact retire h l.id { p with status := .accepted (advanced s p), lander := some a }
      (h l.id p row pending).1 rfl (by simp)

theorem aligned {s : State} (history : Reachable s) : Aligned s := by
  induction history with
  | start => simp [Aligned, initial]
  | next _ step ih => exact aligned_step ih step

/-- If the approval changes state, it lands exactly the live proposal. In
    particular the generation comes from the head, not the change tip. -/
theorem guarded {s t : State} {a : Actor} {l : Land} {answer : Reply}
    (history : Reachable s) (call : land s a l = (t, answer)) (changed : t ≠ s) :
    a = .owner ∧ l.target = s.target ∧ l.expected = s.head ∧ s.head = s.base ∧
    s.phase = .proposed l.id ∧ t.phase = .merged l.id ∧
    t.head = ⟨s.tip.rev, s.head.generation + 1⟩ ∧ answer = .ok t.head ∧
    ∃ p, s.rows l.id = some p ∧ p.status = .pending ∧ p.base = l.expected ∧
      t.rows l.id = some { p with status := .accepted t.head, lander := some .owner } := by
  unfold land at call
  repeat' split at call
  all_goals cases call
  all_goals try contradiction
  rename_i owner _ p row target _ pending expected base
  obtain ⟨phase, name, fromBase, tip⟩ := aligned history l.id p row pending
  simp at owner target expected base
  subst a
  refine ⟨rfl, target.symm.trans name, expected.symm, base.trans fromBase, phase,
    rfl, ?_, rfl, p, row, pending, base.symm.trans expected, ?_⟩
  · simp [accept, advanced, tip]
  · simp [accept, put]

theorem unauthorized (s : State) (a : Actor) (l : Land) (denied : a ≠ .owner) :
    land s a l = (s, .forbidden) := by
  simp [land, denied]

theorem cannot_edit (s : State) (a : Actor) (w : Write) (expected : Ref) (id : Nat)
    (denied : a ≠ .owner) (foreignOrReader : a ≠ s.author ∨ a = .reader ∨ a = .unrecognized) :
    write s a w = (s, .forbidden) ∧ propose s a expected id = (s, .forbidden) := by
  have no : mayEdit a s.author = false := by
    cases a <;> simp_all [mayEdit]
  simp [write, propose, no]

/-- Even special-casing the currently displayed head as a new predecessor
    cannot authorize replay. A moved head also invalidates the old receipt. -/
theorem lost_reply {s t : State} {a : Actor} {l : Land} {answer : Reply}
    (history : Reachable s) (call : land s a l = (t, answer)) (changed : t ≠ s) :
    answer = .ok t.head ∧ t.head.generation = s.head.generation + 1 ∧
    land t a l = (t, answer) ∧
    (∀ other, other ≠ l.expected → land t a { l with expected := other } = (t, .stale)) ∧
    (∀ newer, newer ≠ t.head →
      land { t with head := newer } a l = ({ t with head := newer }, .stale)) := by
  obtain ⟨owner, target, _, _, _, _, head, ok, p, row, pending, base, receipt⟩ :=
    guarded history call changed
  have name := (aligned history l.id p row pending).2.1.trans target.symm
  subst a answer
  refine ⟨rfl, by rw [head], ?_, ?_, ?_⟩
  · simp [land, receipt, name, base]
  · intro other diff
    simp [land, receipt, name, base, diff]
  · intro newer diff
    simp [land, receipt, name, diff]

/-- A rival's commit wins even when its digest equals the old head. Updating
    just the expected head turns Moved into Stale, never approval. -/
theorem rival_wins {s : State} {i : Nat} {p : Proposal} (row : s.rows i = some p)
    (pending : p.status = .pending) (base : p.base = s.head) (rev : Nat) :
    let t := { s with head := ⟨rev, s.head.generation + 1⟩ }
    land t .owner ⟨p.target, s.head, i⟩ = (t, .moved t.head) ∧
    land t .owner ⟨p.target, t.head, i⟩ = (t, .stale) := by
  have diff : (⟨rev, s.head.generation + 1⟩ : Ref) ≠ s.head :=
    fun e => Nat.succ_ne_self _ (congrArg Ref.generation e)
  simp [land, row, pending, base, diff]

/-- A matching write on a proposed change really retires its review, even
    if the new digest coincides with the old digest. -/
theorem edit_retires {s : State} {i : Nat} {p : Proposal} {a : Actor}
    (allowed : mayEdit a s.author = true) (phase : s.phase = .proposed i)
    (row : s.rows i = some p) (rev : Nat) :
    let w : Write := ⟨s.tip, none, rev⟩
    let t := (write s a w).1
    t.phase = .openChange ∧ t.tip = w.next ∧ t.head = s.head ∧
      t.rows i = some { p with status := .superseded } := by
  have diff : s.tip ≠ Write.next ⟨s.tip, none, rev⟩ :=
    fun e => Nat.succ_ne_self _ (congrArg Ref.generation e.symm)
  simp [write, allowed, phase, merged, diff, row, supersede, reopen, put]

private theorem keep_retired {s t : State} {i : Nat} {p : Proposal}
    (row : s.rows i = some p) (old : p.status = .superseded)
    (step : Step s t) : t.rows i = some p := by
  cases step with
  | rival => exact row
  | review a expected id =>
    unfold propose
    repeat' split
    all_goals try exact row
    rename_i fresh
    have diff : i ≠ id := by
      intro eq
      subst id
      rw [row] at fresh
      contradiction
    simp [submit, put, diff, row]
  | edit a w =>
    unfold write
    repeat' split
    all_goals try exact row
    rename_i id _ _ q found
    by_cases eq : i = id
    · subst id
      rw [row] at found
      cases found
      simp [supersede, put, ← old]
    · simp [supersede, put, eq, row]
  | approve a l =>
    unfold land
    repeat' split
    all_goals try exact row
    rename_i q found _ _ pending _ _
    have diff : i ≠ l.id := by
      intro eq
      rw [← eq, row] at found
      cases found
      rw [old] at pending
      contradiction
    simp [accept, put, diff, row]

inductive Later (s : State) : State → Prop where
  | now : Later s s
  | next {t u} : Later s t → Step t u → Later s u

/-- An old id stays unusable across any number of edits, new proposals,
    successful approvals, missed replies and rival commits. -/
theorem superseded_forever {s t : State} {i : Nat} {p : Proposal}
    (row : s.rows i = some p) (old : p.status = .superseded) (later : Later s t)
    (expected : Ref) : land t .owner ⟨p.target, expected, i⟩ = (t, .stale) := by
  have kept : t.rows i = some p := by
    induction later with
    | now => exact row
    | next _ step ih => exact keep_retired ih old step
  simp [land, kept, old]

-- Concrete successful path, with two saves on a single target generation.
-- The old id is tried after re-proposal and the owner loses the first reply.
example :
    let s := initial "main" ⟨10, 4⟩ (.agent 7)
    let w : Write := ⟨s.tip, none, 20⟩
    let a := (write s (.agent 7) w).1
    let b := (propose a (.agent 7) a.tip 11).1
    let c := (write b (.agent 7) ⟨b.tip, none, 30⟩).1
    let d := (propose c (.agent 7) c.tip 12).1
    let request : Land := ⟨"main", s.head, 12⟩
    let approved := land d .owner request
    (write b (.agent 7) w).2 = .saved ⟨20, 5⟩ ∧
    (propose b (.agent 7) a.tip 12).2 = .proposed 11 ∧
    (land d .owner { request with id := 11 }).2 = .stale ∧
    (land d (.agent 7) request).2 = .forbidden ∧
    d.tip = ⟨30, 6⟩ ∧ approved.2 = .ok ⟨30, 5⟩ ∧
    (land approved.1 .owner request).2 = .ok ⟨30, 5⟩ ∧
    (land approved.1 .owner { request with expected := ⟨30, 5⟩ }).2 = .stale := by
  decide

/-- If the write reply was lost and a review is already open for that tip,
    resending both calls preserves every row and returns the original id. -/
theorem retry_during_review {s : State} {a : Actor} {id : Nat} {w : Write}
    (allowed : mayEdit a s.author = true) (phase : s.phase = .proposed id)
    (tip : s.tip = w.next) (rebased : w.onto.getD s.base = s.base) (fresh : Nat) :
    write s a w = (s, .saved w.next) ∧ propose s a w.next fresh = (s, .proposed id) := by
  simp [write, allowed, phase, merged, tip, rebased, propose]

end Codebase
