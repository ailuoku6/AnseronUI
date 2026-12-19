import Replay
set_option autoImplicit false
namespace JS

-- Strings use UTF-16 code units, not Unicode scalar values. Reference
-- equality uses addresses. Numbers store their binary64 representation.
inductive Value where
  | undef | null | boolean (b : Bool) | number (bits : UInt64)
  | str (units : List UInt16) | bigint (n : Int) | symbol (id : Nat) | ref (address : Nat)
  deriving DecidableEq, Repr

inductive Key where
  | str (units : List UInt16) | symbol (id : Nat)
  deriving DecidableEq, Repr

inductive Descriptor where
  | data (v : Value) (writable enumerable configurable : Bool)
  | accessor (getter setter : Option Nat) (enumerable configurable : Bool)
  deriving DecidableEq, Repr

structure Obj where
  proto : Option Nat := none
  extensible : Bool := true
  own : Key → Option Descriptor := fun _ => none

structure Heap where
  next : Nat := 1
  objects : Nat → Option Obj := fun _ => none
  cells : Nat → Option Value := fun _ => none
  scope : Nat := 0

def replace {α β : Type} [DecidableEq α] (f : α → β) (k : α) (v : β) : α → β :=
  fun j => if j = k then v else f j

def store (h : Heap) (id : Nat) (o : Obj) : Heap :=
  { h with objects := replace h.objects id (some o) }

def alloc (h : Heap) (o : Obj) : Nat × Heap :=
  (h.next, {store h h.next o with next := h.next + 1})

def wellAllocated (h : Heap) : Prop := ∀ i, h.next ≤ i → h.objects i = none

theorem fresh (h : Heap) (o : Obj) (ok : wellAllocated h) :
    h.objects (alloc h o).1 = none ∧ (alloc h o).2.objects (alloc h o).1 = some o ∧
    wellAllocated (alloc h o).2 := by
  refine ⟨ok _ (Nat.le_refl _), by simp [alloc,store,replace], ?_⟩
  intro i hi
  simp [alloc,store,replace] at hi ⊢
  rw [if_neg (by omega), ok i (by omega)]

theorem disjoint (h : Heap) (o : Obj) (i j : Nat) (ne : j ≠ i) :
    (store h i o).objects j = h.objects j := by simp [store,replace,ne]

-- Mutable lexical bindings: none denotes the temporal dead zone.
def assignCell (h : Heap) (i : Nat) (v : Value) : Heap :=
  {h with cells := replace h.cells i (some v)}

theorem sharedBinding (h : Heap) (i j : Nat) (v : Value) :
    (assignCell h i v).cells j = if j = i then some v else h.cells j := by rfl

inductive Completion where
  | normal (value : Value)
  | raised (error : Value)
  | returned (value : Value)
  | brk (label : Option Nat)
  | cont (label : Option Nat)
  deriving DecidableEq, Repr

abbrev Run := Heap → Heap × Completion

def seq (a b : Run) : Run := fun h =>
  match a h with
  | (s, .normal _) => b s
  | r => r

def caught (a : Run) (handler : Value → Run) : Run := fun h =>
  match a h with
  | (s, .raised e) => handler e s
  | r => r

def cleanup (a finalizer : Run) : Run := fun h =>
  let (s, first) := a h
  match finalizer s with
  | (t, .normal _) => (t, first)
  | r => r

theorem unwinding (a b : Run) (h s : Heap) (v : Value) (handler : Value → Run)
    (raises : a h = (s,.raised v)) :
    seq a b h = (s,.raised v) ∧ caught a handler h = handler v s := by
  simp [seq,caught,raises]

theorem finallyPreserves (a b : Run) (h s t : Heap) (c : Completion) (v : Value)
    (first : a h = (s,c)) (last : b s = (t,.normal v)) :
    cleanup a b h = (t,c) := by simp [cleanup,first,last]

theorem finallyOverrides (a b : Run) (h s t : Heap) (c d : Completion)
    (first : a h = (s,c)) (last : b s = (t,d)) (abrupt : ∀ v, d ≠ .normal v) :
    cleanup a b h = (t,d) := by
  cases d <;> simp_all [cleanup]

def runScoped (scope : Nat) (callback : Run) : Run := fun h =>
  cleanup callback (fun t =>
    ({t with scope := Replay.restoreScope h.scope scope t.scope}, .normal .undef)) {h with scope := scope}

theorem scopeRestored (scope : Nat) (a : Run) (h : Heap) :
    runScoped scope a h = ({(a {h with scope := scope}).1 with scope := h.scope},
      (a {h with scope := scope}).2) := by rfl

-- A prototype lookup is bounded by the heap's allocation frontier for
-- well-formed acyclic chains. Exhaustion is distinct from a missing key.
inductive Lookup where
  | found (owner : Nat) (d : Descriptor)
  | missing
  | invalid
  deriving DecidableEq, Repr

def lookup (h : Heap) (k : Key) : Nat → Nat → Lookup
  | 0, _ => .invalid
  | fuel+1, id =>
    match h.objects id with
    | none => .invalid
    | some o =>
      match o.own k, o.proto with
      | some d, _ => .found id d
      | none, none => .missing
      | none, some p => lookup h k fuel p

theorem shadowing (h : Heap) (k : Key) (o : Obj) (id fuel : Nat) (d : Descriptor)
    (present : h.objects id = some o) (own : o.own k = some d) :
    lookup h k (fuel+1) id = .found id d := by simp [lookup,present,own]

theorem inherited (h : Heap) (k : Key) (o : Obj) (id p fuel : Nat)
    (present : h.objects id = some o) (absent : o.own k = none) (parent : o.proto = some p) :
    lookup h k (fuel+1) id = lookup h k fuel p := by simp [lookup,present,absent,parent]

abbrev Call := Nat → Value → List Value → Run
def get (call : Call) (typeError : Value) (id : Nat) (k : Key) : Run := fun h =>
  match lookup h k h.next id with
  | .found _ (.data v _ _ _) => (h,.normal v)
  | .found _ (.accessor (some f) _ _ _) => call f (.ref id) [] h
  | .invalid => (h,.raised typeError)
  | _ => (h,.normal .undef)

def update (h : Heap) (o : Obj) (id : Nat) (k : Key) (d : Option Descriptor) : Heap :=
  store h id {o with own := replace o.own k d}

-- Strict assignment to ordinary objects. Inherited writable data creates
-- an own property. Accessors receive the original receiver.
def put (call : Call) (err : Value) (id : Nat) (k : Key) (v : Value) : Run := fun h =>
  let refuse := (h, Completion.raised err)
  match h.objects id with
  | none => refuse
  | some o =>
    let write := fun e c => (update h o id k (some (.data v true e c)), Completion.normal v)
    let create := if o.extensible then write true true else refuse
    match lookup h k h.next id with
    | .found owner (.data _ true e c) => if owner = id then write e c else create
    | .found _ (.accessor _ (some f) _ _) =>
      match call f (.ref id) [v] h with
      | (s,.normal _) => (s,.normal v)
      | r => r
    | .missing => create
    | _ => refuse

def remove (err : Value) (id : Nat) (k : Key) : Run := fun h =>
  match h.objects id with
  | some o =>
    match o.own k with
    | some (.data _ _ _ false) | some (.accessor _ _ _ false) => (h,.raised err)
    | _ => (update h o id k none,.normal (.boolean true))
  | none => (h,.raised err)

theorem readonly (h : Heap) (call : Call) (err v old : Value) (i p : Nat) (k : Key) (e c : Bool)
    (ro : lookup h k h.next i = .found p (.data old false e c)) :
    put call err i k v h = (h,.raised err) := by
  unfold put
  cases h.objects i <;> simp [ro]

theorem accessorReceiver (h : Heap) (call : Call) (err : Value) (i p f : Nat) (k : Key)
    (s : Option Nat) (e c : Bool)
    (getter : lookup h k h.next i = .found p (.accessor (some f) s e c)) :
    get call err i k h = call f (.ref i) [] h := by simp [get,getter]

theorem aliasWrite (h : Heap) (call : Call) (err v old : Value) (i : Nat) (o : Obj) (k : Key)
    (e c : Bool) (live : h.objects i = some o) (pos : h.next > 0)
    (own : o.own k = some (.data old true e c)) :
    get call err i k (put call err i k v h).1 = ((put call err i k v h).1,.normal v) := by
  obtain ⟨fuel, hf⟩ := Nat.exists_eq_succ_of_ne_zero (Nat.ne_of_gt pos)
  simp [get,put,live,hf,lookup,own,update,store,replace]

theorem nonconfigurable (h : Heap) (o : Obj) (k : Key) (id : Nat) (v err : Value)
    (w e : Bool) (live : h.objects id = some o) (own : o.own k = some (.data v w e false)) :
    remove err id k h = (h,.raised err) := by simp [remove,live,own]
end JS

namespace JS
-- Explicit roots include lexical cells, suspended jobs and captured closures.
inductive Live (h : Heap) (roots : List Nat) : Nat → Prop where
  | root {i} : i ∈ roots → Live h roots i
  | parent {i o p} : Live h roots i → h.objects i = some o → o.proto = some p → Live h roots p
  | data {i o k p w e c} : Live h roots i → h.objects i = some o →
      o.own k = some (.data (.ref p) w e c) → Live h roots p
  | function {i o k a b e c f} : Live h roots i → h.objects i = some o →
      o.own k = some (.accessor a b e c) → (a = some f ∨ b = some f) → Live h roots f

def sweep (h : Heap) (marked : Nat → Bool) : Heap :=
  {h with objects := fun i => if marked i then h.objects i else none}

theorem lookupAfterSweep (h : Heap) (roots : List Nat) (marked : Nat → Bool)
    (covers : ∀ i, Live h roots i → marked i = true)
    (id : Nat) (k : Key) (fuel : Nat) (live : Live h roots id) :
    lookup (sweep h marked) k fuel id = lookup h k fuel id := by
  induction fuel generalizing id with
  | zero => rfl
  | succ n ih =>
    have kept : (sweep h marked).objects id = h.objects id := by simp [sweep,covers id live]
    rw [lookup,lookup,kept]
    cases hobj : h.objects id with
    | none => rfl
    | some obj =>
      simp only
      cases obj.own k with
      | some d => rfl
      | none =>
        cases hp : obj.proto with
        | none => rfl
        | some p => exact ih p (.parent live hobj hp)
end JS

namespace JS
-- The payload below the sign bit distinguishes infinities from NaNs.
def magnitude (bits : UInt64) := bits &&& 0x7fffffffffffffff
def nanBits (bits : UInt64) : Bool := magnitude bits > 0x7ff0000000000000

def sameValue : Value → Value → Bool
  | .number x, .number y => (nanBits x && nanBits y) || x == y
  | x,y => decide (x = y)

def strictEqual : Value → Value → Bool
  | .number x, .number y =>
    !nanBits x && !nanBits y && (x == y || (magnitude x == 0 && magnitude y == 0))
  | x,y => decide (x = y)

theorem nanComparison (x y : UInt64) (a : nanBits x) (b : nanBits y) :
    sameValue (.number x) (.number y) = true ∧ strictEqual (.number x) (.number y) = false := by
  simp [sameValue, strictEqual, a, b]

theorem signedZero :
    sameValue (.number 0) (.number 0x8000000000000000) = false ∧
    strictEqual (.number 0) (.number 0x8000000000000000) = true := by decide

theorem identity (i j : Nat) :
    (sameValue (.ref i) (.ref j) = true ↔ i = j) ∧
    (strictEqual (.ref i) (.ref j) = true ↔ i = j) := by simp [sameValue,strictEqual]

-- ValidateAndApplyPropertyDescriptor for complete descriptors. Partial
-- descriptor completion and ToPropertyDescriptor are separate operations.
def accepts (extensible : Bool) : Option Descriptor → Descriptor → Bool
  | none, _ => extensible
  | some (.data _ _ _ true), _ | some (.accessor _ _ _ true), _ => true
  | some (.data x writable e false), .data y w f false =>
    e == f && (writable || (!w && sameValue x y))
  | some (.accessor a b e false), .accessor c d f false =>
    e == f && a == c && b == d
  | _, _ => false

def defineOwn (err : Value) (id : Nat) (k : Key) (d : Descriptor) : Run := fun h =>
  match h.objects id with
  | none => (h,.raised err)
  | some o =>
    if accepts o.extensible (o.own k) d then
      (update h o id k (some d),.normal (.ref id))
    else (h,.raised err)

theorem frozenData (extensible e f w c : Bool) (v x : Value) :
    accepts extensible (some (.data v false e false)) (.data x w f c) = true ↔
    c = false ∧ e = f ∧ w = false ∧ sameValue v x = true := by
  cases c <;> simp [accepts]

theorem defineRejected (h : Heap) (i : Nat) (o : Obj) (err : Value) (k : Key) (d : Descriptor)
    (present : h.objects i = some o) (bad : accepts o.extensible (o.own k) d = false) :
    defineOwn err i k d h = (h,.raised err) := by simp [defineOwn,present,bad]

def readCell (err : Value) (i : Nat) : Run := fun h =>
  match h.cells i with
  | none => (h,.raised err)
  | some v => (h,.normal v)

theorem temporalDeadZone (h : Heap) (err x : Value) (i : Nat) (unset : h.cells i = none) :
    readCell err i h = (h,.raised err) ∧
    readCell err i (assignCell h i x) = (assignCell h i x,.normal x) := by
  simp [readCell,unset,assignCell,replace]
end JS

namespace JS

-- Internal references (including cycles) are unrestricted. Only incoming
-- references from the retained heap and the explicit root set matter.
structure Detached (h : Heap) (roots : List Nat) (owned : Nat → Prop) : Prop where
  root : ∀ i ∈ roots, ¬ owned i
  parent : ∀ i o p, ¬ owned i → h.objects i = some o → o.proto = some p → ¬ owned p
  data : ∀ i o k p w e c, ¬ owned i → h.objects i = some o →
    o.own k = some (.data (.ref p) w e c) → ¬ owned p
  accessor : ∀ i o k a b e c f, ¬ owned i → h.objects i = some o →
    o.own k = some (.accessor a b e c) → (a = some f ∨ b = some f) → ¬ owned f

theorem detachedUnreachable {h : Heap} {roots : List Nat} {owned : Nat → Prop}
    (cut : Detached h roots owned) {i : Nat} (live : Live h roots i) : ¬ owned i := by
  induction live with
  | root member => exact cut.root _ member
  | parent _ obj proto ih => exact cut.parent _ _ _ ih obj proto
  | data _ obj field ih => exact cut.data _ _ _ _ _ _ _ ih obj field
  | function _ obj field ref ih => exact cut.accessor _ _ _ _ _ _ _ _ ih obj field ref

theorem detachedCollected {h : Heap} {roots : List Nat} {owned : Nat → Prop}
    (cut : Detached h roots owned) (marked : Nat → Bool)
    (sound : ∀ i, marked i = true → Live h roots i) {i : Nat} (member : owned i) :
    (sweep h marked).objects i = none := by
  have unmarked : marked i ≠ true := fun m => detachedUnreachable cut (sound i m) member
  simp [sweep, unmarked]

end JS
