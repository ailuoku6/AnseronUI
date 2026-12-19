import Protocol
import Replay
set_option autoImplicit false
open Replay

theorem chunkAdmission (b valid : Bool) (t u i n : Nat) :
    rejectChunk b t u i n valid = false ↔ b ∧ t = u ∧ i < n ∧ valid := by
  simp [rejectChunk, and_assoc]

theorem chunkCompletion (b : Bool) (t u s n c m p q : Nat) :
    (incomplete b t u s n c m = false ↔ b ∧ t = u ∧ s = n ∧ c = m) ∧
    (conflict p q = true ↔ p ≠ q) := by
  simp [incomplete, conflict, and_assoc]

theorem packetProjection (s : State) (g : Nat) (e : Event) :
    (if rejectPacket s.alive s.generation g then s else step s e) = deliver s (.packet g e) ∧
    (if rejectCreate g s.generation s.alive then s else {generation := g}) = deliver s (.create g) := by
  cases h : s.alive <;> simp [deliver, rejectPacket, rejectCreate, h, ite_not]
  by_cases lt : s.generation < g
  · simp [lt, Nat.not_le_of_lt lt]
  · simp [lt, Nat.le_of_not_lt lt]

theorem ackActions (p r b : Bool) (i j : Nat) :
    acknowledge p r b i j =
      if p ∧ r ∧ b = false ∧ i = j then [.progress, .busy, .finalize] else [] := by
  by_cases h : i = j <;> cases p <;> cases r <;> cases b <;> simp [acknowledge, ignoreAck,h]

-- Match the successful ACK abstraction only for prepared, non-finalizing drafts.
theorem ackProjection (s : State) (i : Nat) :
    (if (acknowledge s.pending.isSome true false i (s.pending.getD 0)).isEmpty then s
     else {s with pending := none, through := i, published := i :: s.published}) = step s (.ack i) := by
  cases h : s.pending with
  | none => simp [h, ackActions,step]
  | some j =>
    by_cases eq : i = j <;> simp [h, ackActions,step,eq,Ne.symm]

theorem finalizeGate (a p b : Bool) (g h i j : Nat) :
    (ignoreCore a g h p i j = false ∧ publish b) ↔ a ∧ g = h ∧ p ∧ i = j ∧ b := by
  simp [ignoreCore,publish,and_assoc]

theorem resetGates (r c h : Bool) (g k i t : Nat) :
    (hostAck r i t = true ↔ r ∧ i = t) ∧
    (coreAck g k r t i = true ↔ g = k ∧ r ∧ t = i) ∧
    (waitReset c h = false ↔ c ∧ h) := by
  simp [hostAck,coreAck,waitReset,and_assoc]

theorem moduleAdmission (a d : Bool) (r o : Nat) :
    denyInvoke a d r o = false ↔ a ∧ d = false ∧ r = o := by
  simp [denyInvoke,and_assoc]

theorem moduleActions (p a ok : Bool) (m o s : Nat) :
    complete p a m ok = (if p ∧ a ∧ m = 0 then [.erase, if ok then .resolve else .reject] else []) ∧
    cancel o s = (if o = s then [.erase,.cancel,.disposed] else []) := by
  by_cases h : m = 0 <;> cases p <;> cases a <;> cases ok <;>
    simp [complete, ignoreResult, resolveOK, cancel, cancelOwner, h]

-- One fresh (surface, generation, requestId) entry. No reallocation under this key.
inductive Message where
  | result (generation : Nat) (active ok : Bool)
  | release (slot : Nat)

def terminal (g o : Nat) (m : Message) : List Action :=
  match m with
  | .result gen active ok => if rejectPacket true g gen then [] else complete true active 0 ok
  | .release slot => cancel o slot

def callbacks (g o : Nat) (pending : Bool) : List Message → List Action
  | [] => []
  | m :: ms =>
    let trace := if pending then terminal g o m else []
    trace.drop 1 ++ callbacks g o (pending && !(trace.contains .erase)) ms

theorem noLateResult (g o : Nat) (xs : List Message) : callbacks g o false xs = [] := by
  induction xs <;> simp_all [callbacks]

theorem cancelled (g o : Nat) (xs : List Message) :
    callbacks g o true (.release o :: xs) = [.cancel,.disposed] := by
  simp [callbacks,terminal,cancel,cancelOwner,noLateResult]

theorem settledOnce (g o : Nat) (ok : Bool) (xs : List Message) :
    callbacks g o true (.result g true ok :: xs) = [if ok then .resolve else .reject] := by
  cases ok <;> simp [callbacks,terminal,rejectPacket,complete,ignoreResult,resolveOK,noLateResult]

theorem isolated (g h o s : Nat) (hg : g ≠ h) (ho : o ≠ s) (xs : List Message) :
    callbacks g o true (.result h true true :: .release s :: xs) = callbacks g o true xs := by
  simp [callbacks,terminal,rejectPacket,cancel,cancelOwner,hg,ho]

theorem hookCount (n k : Nat) : badHookCount true n k = false ↔ n = k := by
  simp [badHookCount]

theorem hookQueue (xs : List Nat) (mark i : Nat) :
    i ∈ xs.filter (fun k => keepUpdate k mark) ↔ i ∈ xs ∧ mark < i := by
  simp [keepUpdate]

theorem effectOrder (k : Nat) (mounted same installed : Bool) :
    phases k k (changed mounted same) installed =
    if mounted && same then [] else if installed then [.cleanup,.setup] else [.setup] := by
  cases mounted <;> cases same <;> cases installed <;> simp [phases,changed,cleanup,setup]

inductive Lifecycle where
  | discard
  | commit (same hasCleanup : Bool)
  | remove

-- Project one slot to (mounted, ownsCleanup). Model setup failures as hasCleanup=false.
def lifecycle (state : Bool × Bool) : Lifecycle → (Bool × Bool) × List Action
  | .discard => (state, [])
  | .remove => ((false,false), if unmount 1 1 state.2 then [.cleanup] else [])
  | .commit same acquired =>
    let dirty := changed state.1 same
    ((true, if dirty then acquired else state.2), phases 1 1 dirty state.2)

theorem removeOnce (s : Bool × Bool) :
    lifecycle s .remove = ((false,false), if s.2 then [.cleanup] else []) ∧
    lifecycle (lifecycle s .remove).1 .remove = ((false,false),[]) ∧
    lifecycle s .discard = (s,[]) := by simp [lifecycle,unmount]

-- Cleanup consumes an installed callback. A new callback requires a setup.
theorem cleanupBound (s : Bool × Bool) (xs : List Lifecycle) :
    let actions := (xs.foldl (fun (a : (Bool × Bool) × List Action) e =>
      let r := lifecycle a.1 e
      (r.1, a.2 ++ r.2)) (s,[])).2
    actions.count .cleanup ≤ actions.count .setup + s.2.toNat := by
  suffices aux : ∀ (ys : List Lifecycle) (st : Bool × Bool) (acc : List Action),
      let out := (ys.foldl (fun (a : (Bool × Bool) × List Action) e =>
        let r := lifecycle a.1 e
        (r.1, a.2 ++ r.2)) (st,acc)).2
      out.count .cleanup + acc.count .setup ≤ out.count .setup + acc.count .cleanup + st.2.toNat by
    simpa using aux xs s []
  intro ys
  induction ys with
  | nil => intro st acc; simp; omega
  | cons e ys ih =>
    intro st acc
    have h := ih (lifecycle st e).1 (acc ++ (lifecycle st e).2)
    have one : (lifecycle st e).2.count .cleanup + (lifecycle st e).1.2.toNat ≤
        (lifecycle st e).2.count .setup + st.2.toNat := by
      obtain ⟨a,b⟩ := st
      cases e <;> cases a <;> cases b <;> try rfl
      all_goals first | decide | (rename_i x y; cases x <;> cases y <;> decide)
    simp only [List.foldl_cons,List.count_append] at *
    omega

-- Absence differs from null. Nat identifies Object.is equivalence classes.
abbrev Props := Nat → Option Nat
def patch (base next : Props) (extra : Nat → Bool) : Props :=
  fun k =>
    let set := (next k).isSome && (writeProp (base k == next k) || extra k)
    let unset := (base k).isSome && deleteProp (next k).isSome
    if unset then none else if set then next k else base k

theorem propRoundTrip (a b : Props) (extra : Nat → Bool) : patch a b extra = b := by
  funext k
  cases ha : a k <;> cases hb : b k <;> simp [patch,ha,hb,writeProp,deleteProp]
  exact fun h _ => h

theorem inputPair (v r : Bool) : pair v r = false ↔ v = false ∧ r = false := by simp [pair]

def children (a b : List Nat) : List Nat :=
  if sameOutput a.length b.length (decide (∀ i : Fin a.length, a[i.val]? = b[i.val]?)) then a else b

theorem childOrder (a b : List Nat) : children a b = b := by
  unfold children
  split
  · rename_i h
    simp [sameOutput] at h
    apply List.ext_getElem
    · exact h.1
    · intro i ha hb
      simpa [ha,hb] using h.2 ⟨i,ha⟩
  · rfl

theorem commandGates (a b : Bool) (p q : Nat) :
    (detach a b p q = true ↔ a ∧ b ∧ p ≠ q) ∧
    (removeRoot a b p true = true ↔ a ∧ b = false) ∧
    (removeRoot a b p false = true ↔ a ∧ b = false ∧ p = 0) ∧
    (sendPatch a b = true ↔ a ∨ b) ∧ (Replay.bind a b = true ↔ a ≠ b) := by
  cases a <;> cases b <;> simp [detach,removeRoot,sendPatch,Replay.bind]

-- The built prefix is fixed. In the suffix, matching heads need no move.
-- Otherwise moving an existing id erases its old occurrence before insertion.
def splice : List Nat → List Nat → List Nat
  | [], old => old
  | id :: ids, old =>
    let skip := match old with
      | [] => false
      | head :: _ => skipSplice head id
    if skip then old.take 1 ++ splice ids old.tail
    else id :: splice ids (old.erase id)

theorem keyedOrder (target old : List Nat) (unique : old.Nodup)
    (survivors : ∀ k ∈ old, k ∈ target) : splice target old = target := by
  induction target generalizing old with
  | nil =>
    cases old with
    | nil => rfl
    | cons x xs => have := survivors x (by simp); simp at this
  | cons x xs ih =>
    have tail : splice xs (old.erase x) = xs := by
      apply ih _ (unique.erase x)
      intro k hk
      obtain ⟨ne,mem⟩ := unique.mem_erase_iff.mp hk
      exact (List.mem_cons.mp (survivors k mem)).resolve_left ne
    cases old with
    | nil => simp [splice] at tail ⊢; exact tail
    | cons y ys =>
      by_cases h : y = x
      · subst y; simp [splice,skipSplice] at tail ⊢; exact tail
      · simpa [splice,skipSplice,h] using tail

theorem reparent (target old : List Nat) (parent : Nat) (before after : Nat → Nat)
    (unique : old.Nodup) (membership : ∀ k, after k = parent → k ∈ target) :
    splice target (old.filter (fun k => retainChild (after k) parent (before k))) = target := by
  apply keyedOrder _ _ (unique.filter _)
  intro k hk
  simp [retainChild] at hk
  exact membership _ hk.2.1


structure Node where
  props : Props
  style : Props
  children : List Nat
  events : List Nat

-- Keys 0 and 1 stand for value and inputRevision. Both fields are
-- included when either changed on a valid controlled input.
def forcePair (a b : Props) (k : Nat) : Bool :=
  let writes := fun j => (b j).isSome && writeProp (a j == b j)
  decide (k ≤ 1) && pair (writes 0) (writes 1)

abbrev Tree := Nat → Option Node
def incremental (old target : Tree) (dirty : Nat → Bool) : Tree := fun id =>
  if dirty id then
    match old id, target id with
    | some a, some b => some ⟨patch a.props b.props (forcePair a.props b.props),
        patch a.style b.style (fun _ => false), children a.children b.children,
        if a.events == b.events then a.events else b.events⟩
    | _, out => out
  else old id

theorem renderEquivalent (old target : Tree) (dirty : Nat → Bool)
    (complete : ∀ i, dirty i = false → old i = target i) : incremental old target dirty = target := by
  funext i
  cases hd : dirty i
  · simp [incremental,hd,complete i hd]
  · cases ha : old i <;> cases hb : target i <;>
      simp [incremental,hd,ha,hb,propRoundTrip,childOrder]
    split <;> simp_all


theorem hookOrder (old : Bool) (k expected : Nat) :
    let bad := old && (k != expected)
    stateMismatch old k expected = bad ∧ reducerMismatch old k expected = bad ∧
    refMismatch old k expected = bad ∧ effectMismatch old k expected = bad ∧
    memoMismatch old k expected = bad ∧ servicesMismatch old k expected = bad := by
  simp [stateMismatch, reducerMismatch, refMismatch, effectMismatch, memoMismatch, servicesMismatch]

-- Object.is classes include a distinct identity for each object and signed zero.
def compareSlots : List Nat → List Nat → Bool
  | [], [] => true
  | i::xs, j::ys => if different (i == j) then false else compareSlots xs ys
  | _, _ => false

theorem compareSlotsEq (a b : List Nat) : compareSlots a b = true ↔ a = b := by
  induction a generalizing b with
  | nil => cases b <;> simp [compareSlots]
  | cons i xs ih =>
    cases b with
    | nil => simp [compareSlots]
    | cons j ys =>
      by_cases h : i = j <;> simp [compareSlots,different,h,ih]

def sameDeps (a b : Option (List Nat)) : Bool :=
  if invalidDeps a.isSome.toNat b.isSome.toNat 0 (a.getD []).length (b.getD []).length
  then false else compareSlots (a.getD []) (b.getD [])

theorem effectDeps (a b : Option (List Nat)) :
    changed true (sameDeps a b) = false ↔ ∃ xs, a = some xs ∧ b = some xs := by
  cases a <;> cases b <;> simp [changed,sameDeps,invalidDeps,compareSlotsEq]
  grind


-- Validated trace alphabet. beginTx and reset carry the new id / cutoff
-- supplied by transport. Only outgoing, successful finalize round trips
-- collapse to an ACK. An already-open reset gate stays open on duplicates.
def projectEvent (s : State) (e : Event) : State :=
  match e with
  | .ack i =>
    if (acknowledge s.pending.isSome true false i (s.pending.getD 0)).isEmpty then s
    else {s with pending := none, through := i, published := i :: s.published}
  | .hostAck t => if hostAck true t s.token then {s with host := true} else s
  | .coreAck t => if coreAck s.generation s.generation true s.token t then {s with core := true} else s
  | .release => {s with alive := false, pending := none}
  | .beginTx i =>
    if !waitReset s.core s.host && s.pending.isNone && decide (s.through < i) then
      {s with pending := some i} else s
  | .reset t k => step s (.reset t k)

def project (s : State) : Wire → State
  | .create g => if rejectCreate g s.generation s.alive then s else {generation := g}
  | .packet g e => if rejectPacket s.alive s.generation g then s else projectEvent s e

theorem eventAgreement (s : State) (e : Event) : projectEvent s e = step s e := by
  cases e with
  | ack i => exact ackProjection s i
  | beginTx i => simp [projectEvent,step,waitReset,and_comm]
  | hostAck t => simp [projectEvent,step,hostAck]
  | coreAck t => simp [projectEvent,step,coreAck, @eq_comm Nat s.token t]
  | _ => rfl

theorem traceAgreement (s : State) (xs : List Wire) :
    xs.foldl project s = xs.foldl deliver s := by
  have agrees : project = deliver := by
    funext a w
    cases w with
    | create g => exact (packetProjection a g .release).2
    | packet g e =>
      simp only [project,eventAgreement]
      exact (packetProjection a g e).1
  rw [agrees]

theorem projectionSafe (xs : List Wire) :
    safe (xs.foldl project {}) := by
  rw [traceAgreement]
  exact (generations xs {} (by simp [safe])).1

