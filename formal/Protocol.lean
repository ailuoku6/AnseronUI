import Std
set_option autoImplicit false

-- A chunk is an opaque payload, indexed within one validated transaction.
abbrev Buffer := Nat → Option Nat
def putChunk (b : Buffer) (i v : Nat) : Buffer :=
  fun j => if j = i ∧ b i = none then some v else b j

def assemble (n : Nat) (b : Buffer) : Option (List Nat) :=
  let slots := List.range n
  if slots.all (fun i => (b i).isSome) then
    some (slots.map fun i => (b i).getD 0)
  else none

theorem retained (b : Buffer) (i v : Nat) (h : b i = some v) (xs : List (Nat × Nat)) :
    (xs.foldl (fun a p => putChunk a p.1 p.2) b) i = some v := by
  induction xs generalizing b with
  | nil => exact h
  | cons x xs ih =>
    apply ih
    simp [putChunk, h]
    intro eq
    rw [← eq,h]
    simp

theorem ordered (b : Buffer) (n : Nat) (xs : List Nat) (h : assemble n b = some xs) :
    xs = (List.range n).map (fun i => (b i).getD 0) ∧ ∀ i < n, (b i).isSome = true := by
  unfold assemble at h
  simp only at h
  split at h
  · rename_i allSlots
    simp only [List.all_eq_true, List.mem_range] at allSlots
    exact ⟨(Option.some.inj h).symm, allSlots⟩
  · contradiction

structure State where
  generation : Nat := 1
  alive : Bool := true
  through : Nat := 0
  pending : Option Nat := none
  token : Nat := 0
  host : Bool := true
  core : Bool := true
  published : List Nat := []
  deriving Repr, DecidableEq

inductive Event where
  | beginTx (id : Nat)
  | ack (id : Nat)
  | reset (token cutoff : Nat)
  | hostAck (token : Nat)
  | coreAck (token : Nat)
  | release
  deriving Repr

-- A matching ACK abstracts the successful FinalizeRender round trip.
def step (s : State) (e : Event) : State :=
  match e with
  | .beginTx i =>
    if s.host && s.core && s.pending.isNone && decide (s.through < i) then
      {s with pending := some i} else s
  | .ack i =>
    if s.pending = some i then
      {s with pending := none, through := i, published := i :: s.published} else s
  | .reset t k =>
    if t > s.token then
      {s with pending := none, through := max k s.through, token := t, host := false, core := false} else s
  | .hostAck t => if t = s.token then {s with host := true} else s
  | .coreAck t => if t = s.token then {s with core := true} else s
  | .release => {s with alive := false, pending := none}

def safe (s : State) : Prop :=
  (∀ i ∈ s.published, i ≤ s.through) ∧ s.published.Nodup ∧
  ∀ i, s.pending = some i → s.through < i ∧ s.host = true ∧ s.core = true

theorem preserves (s : State) (e : Event) (h : safe s) : safe (step s e) := by
  obtain ⟨bound, unique, pending⟩ := h
  cases e with
  | ack i =>
    simp only [step]
    split
    · rename_i eq
      have lt := (pending i eq).1
      have fresh : i ∉ s.published := fun m => Nat.not_le_of_lt lt (bound i m)
      simp [safe, fresh, unique]
      exact fun j hj => Nat.le_trans (bound j hj) (Nat.le_of_lt lt)
    · exact ⟨bound, unique, pending⟩
  | reset t k =>
    simp only [step]
    split
    · simp [safe, unique]
      exact fun j hj => Nat.le_trans (bound j hj) (Nat.le_max_right _ _)
    · exact ⟨bound, unique, pending⟩
  | beginTx i =>
    simp only [step]
    split
    · rename_i eq
      simp at eq
      simp [safe, unique, eq]
      exact bound
    · exact ⟨bound, unique, pending⟩
  | hostAck t | coreAck t =>
    simp only [step]
    split
    · exact ⟨bound, unique, by intro i hi; obtain ⟨a,b,c⟩ := pending i hi; simp [a,b,c]⟩
    · exact ⟨bound, unique, pending⟩
  | release => simp [step, safe, unique]; exact bound

theorem history (xs : List Event) (s : State) (h : safe s) : safe (xs.foldl step s) := by
  induction xs generalizing s with
  | nil => exact h
  | cons x xs ih => exact ih _ (preserves s x h)

theorem once (xs : List Event) : (xs.foldl step {}).published.Nodup :=
  (history xs {} (by simp [safe])).2.1

theorem staleAck (s : State) (i : Nat) (h : s.pending ≠ some i) : step s (.ack i) = s := by
  simp [step, h]

theorem monotone (s : State) (e : Event) (h : safe s) : s.through ≤ (step s e).through := by
  cases e <;> simp only [step] <;> try split
  all_goals first | exact Nat.le_refl _ | exact Nat.le_max_right _ _ | exact Nat.le_of_lt (h.2.2 _ (by assumption)).1

theorem cutoff (s : State) (h : safe s) (xs : List Event) :
    s.through ≤ (xs.foldl step s).through := by
  induction xs generalizing s with
  | nil => exact Nat.le_refl _
  | cons e xs ih => exact Nat.le_trans (monotone s e h) (ih _ (preserves s e h))

-- A reset cannot be bypassed by replaying an old acknowledgement.
-- While either side is closed, no event may publish a new transaction.
theorem recoveryBarrier (s : State) (h : safe s) (e : Event)
    (closed : s.host = false ∨ s.core = false) :
    (step s e).published = s.published := by
  cases e <;> simp only [step] <;> try split
  all_goals try rfl
  rename_i i eq
  obtain ⟨_, host, core⟩ := h.2.2 i eq
  simp [host,core] at closed

theorem wrongToken (s : State) (t : Nat) (bad : t ≠ s.token) :
    step s (.hostAck t) = s ∧ step s (.coreAck t) = s := by
  simp [step, bad]

theorem resetFence (s : State) (h : safe s) (t k : Nat) (fresh : s.token < t) (xs : List Event)
    (i : Nat) (p : (xs.foldl step (step s (.reset t k))).pending = some i) : k < i := by
  have lt := (history xs _ (preserves s (.reset t k) h)).2.2 i p
  have b := cutoff _ (preserves s (.reset t k) h) xs
  have a : k ≤ (step s (.reset t k)).through := by simp [step, fresh]; exact Nat.le_max_left _ _
  exact Nat.lt_of_le_of_lt (Nat.le_trans a b) lt.1

inductive Wire where
  | create (g : Nat)
  | packet (g : Nat) (event : Event)

def deliver (s : State) : Wire → State
  | .create g => if !s.alive && decide (s.generation < g) then {generation := g} else s
  | .packet g e => if s.alive && decide (s.generation = g) then step s e else s

theorem stalePacket (s : State) (g : Nat) (e : Event)
    (bad : s.generation ≠ g ∨ s.alive = false) : deliver s (.packet g e) = s := by
  rcases bad with h | h <;> simp [deliver,h]

theorem noResurrection (s : State) (g : Nat) (e : Event) (h : g ≤ s.generation) :
    deliver (step s .release) (.create g) = step s .release ∧
    deliver (step s .release) (.packet g e) = step s .release := by
  simp [deliver, step, Nat.not_lt_of_ge h]

theorem stableGeneration (s : State) (e : Event) : (step s e).generation = s.generation := by
  cases e <;> simp only [step] <;> try split
  all_goals rfl

theorem generations (xs : List Wire) (s : State) (h : safe s) :
    safe (xs.foldl deliver s) ∧ s.generation ≤ (xs.foldl deliver s).generation := by
  induction xs generalizing s with
  | nil => exact ⟨h, Nat.le_refl _⟩
  | cons x xs ih =>
    have next : safe (deliver s x) ∧ s.generation ≤ (deliver s x).generation := by
      cases x <;> simp only [deliver] <;> split
      · rename_i eq
        simp at eq
        exact ⟨by simp [safe],Nat.le_of_lt eq.2⟩
      · exact ⟨h,Nat.le_refl _⟩
      · exact ⟨preserves _ _ h, by rw [stableGeneration]; exact Nat.le_refl _⟩
      · exact ⟨h,Nat.le_refl _⟩
    exact ⟨(ih _ next.1).1,Nat.le_trans next.2 (ih _ next.1).2⟩

example : ([Event.beginTx 1, .ack 1, .ack 1].foldl step {}).published = [1] := by decide
example : assemble 2 (putChunk (putChunk (fun _ => none) 1 20) 0 10) = some [10,20] := by decide
#print axioms retained
#print axioms ordered
#print axioms once
#print axioms staleAck
#print axioms resetFence
#print axioms recoveryBarrier
#print axioms wrongToken
#print axioms stalePacket
#print axioms noResurrection
#print axioms generations
