import Safety
set_option autoImplicit false
namespace Dirty
open Replay

theorem ownerGuards (a b : Bool) :
    (skipDispatch a b = false ↔ a ∧ b = false) ∧
    (visitedOwner a b = false ↔ a = false ∧ b = false) ∧
    (skipRegion a b = false ↔ a ∧ b = false) ∧
    (syncInput a b = true ↔ a ∧ b = false) := by
  simp [skipDispatch,visitedOwner,skipRegion,syncInput]

theorem reuseGate (m p c q : Bool) (old next : Nat) :
    canReuse m old next p c q = true ↔ m ∧ old = next ∧ p ∧ c ∧ q = false := by
  simp [canReuse,and_assoc]

theorem providerGate (kind provider : Nat) (same : Bool) :
    (notifyConsumers kind provider same = true ↔ kind = provider ∧ same = false) ∧
    (propagate same = true ↔ same = false) := by simp [notifyConsumers,propagate]

-- Edges are directed from an input to its dependent. Each pass consumes
-- one edge. This computes the least fixed point even with cycles or duplicates.
abbrev Graph := List (Nat × Nat)
def crossing (seen : List Nat) (e : Nat × Nat) : Bool :=
  seen.contains e.1 && !(seen.contains e.2)

def expand : Nat → Graph → List Nat → List Nat
  | 0, _, seen => seen
  | fuel+1, graph, seen =>
    match graph.find? (crossing seen) with
    | none => seen
    | some e => expand fuel (graph.erase e) (e.2 :: seen)

def closed (graph : Graph) (seen : List Nat) : Prop :=
  ∀ e ∈ graph, e.1 ∈ seen → e.2 ∈ seen

theorem saturation (fuel : Nat) (g : Graph) (xs : List Nat) (enough : g.length ≤ fuel) :
    xs ⊆ expand fuel g xs ∧ closed g (expand fuel g xs) := by
  induction fuel generalizing g xs with
  | zero =>
    have : g = [] := by simpa using enough
    simp [this,closed,expand]
  | succ n ih =>
    rw [expand]
    cases hit : g.find? (crossing xs) with
    | none =>
      refine ⟨fun _ h => h, ?_⟩
      intro e he before
      have h := List.find?_eq_none.mp hit e he
      simpa [crossing,before] using h
    | some e =>
      have mem := List.mem_of_find?_eq_some hit
      have limit : (g.erase e).length ≤ n := by rw [List.length_erase_of_mem mem]; omega
      obtain ⟨sub,done⟩ := ih (g.erase e) (e.2 :: xs) limit
      refine ⟨fun _ h => sub (List.mem_cons_of_mem _ h), ?_⟩
      intro f hf first
      by_cases eq : f = e
      · subst f; exact sub (by simp)
      · exact done f ((List.mem_erase_of_ne eq).mpr hf) first

inductive Reach (g : Graph) (seeds : List Nat) : Nat → Prop where
  | initial {i} : i ∈ seeds → Reach g seeds i
  | next {a b} : Reach g seeds a → (a,b) ∈ g → Reach g seeds b

theorem sound (fuel : Nat) (g allowed : Graph) (xs seeds : List Nat) (sub : g ⊆ allowed)
    (known : ∀ i ∈ xs, Reach allowed seeds i) :
    ∀ i ∈ expand fuel g xs, Reach allowed seeds i := by
  induction fuel generalizing g xs with
  | zero => exact known
  | succ n ih =>
    rw [expand]
    cases hit : g.find? (crossing xs) with
    | none => exact known
    | some e =>
      apply ih (g.erase e) (e.2 :: xs) (fun _ h => sub (List.mem_of_mem_erase h))
      intro i hi
      rcases List.mem_cons.mp hi with eq | prev
      · subst i
        have step := List.find?_some hit
        simp [crossing] at step
        exact .next (known e.1 step.1) (sub (List.mem_of_find?_eq_some hit))
      · exact known _ prev

def discover (g : Graph) (xs : List Nat) := expand g.length g xs

theorem exactDiscovery (g : Graph) (seeds : List Nat) (i : Nat) :
    i ∈ discover g seeds ↔ Reach g seeds i := by
  constructor
  · exact sound g.length g g seeds seeds (fun _ h => h) (fun _ h => .initial h) i
  · intro h
    obtain ⟨initial,done⟩ := saturation g.length g seeds (by omega)
    induction h with
    | initial h => exact initial h
    | next _ edge ih => exact done _ edge ih

inductive Update where
  | state (active disposed : Bool)
  | input (present removed : Bool)
  | provider (same : Bool)
  | output (same : Bool)
  | structural

structure Change where
  id : Nat
  kind : Update
  value : Option Node

def accepted : Update → Bool
  | .state a d => !skipDispatch a d
  | .input p r => syncInput p r
  | .provider same => notifyConsumers 1 1 same
  | .output same => propagate same
  | .structural => true

-- Source changes take effect independently of the queue implementation.
def commit (old : Tree) (w : Change) : Tree :=
  let applies := match w.kind with
    | .state a d => a && !d
    | .input p r => p && !r
    | .provider same | .output same => !same
    | .structural => true
  fun i => if applies && i == w.id then w.value else old i

def seeds (xs : List Change) : List Nat := (xs.filter (fun w => accepted w.kind)).map Change.id

theorem untouched (xs : List Change) (old : Tree) (i : Nat) (quiet : i ∉ seeds xs) :
    xs.foldl commit old i = old i := by
  induction xs generalizing old with
  | nil => rfl
  | cons w ws ih =>
    have h : i ∉ seeds ws := by
      intro hi
      apply quiet
      by_cases yes : accepted w.kind <;> simp_all [seeds]
    rw [List.foldl_cons, ih _ h]
    by_cases eq : i = w.id
    · subst i
      have no : accepted w.kind = false := by
        cases yes : accepted w.kind with
        | false => rfl
        | true =>
          simp [seeds,yes] at quiet
      cases hk : w.kind <;> simp_all [commit,accepted,skipDispatch,syncInput,notifyConsumers,propagate]
    · simp [commit,eq]

def inputs (g : Graph) (i : Nat) := g.filterMap (fun e => if e.2 = i then some e.1 else none)

-- A pure node reads local state and the ordered list of dependency outputs.
-- Arbitrary finite depth, including repeated visits and dynamic topology in
-- the local state. Use the union of old and new dependency edges.
abbrev Build := Nat → Option Node → List (Option Node) → Option Node
def render (g : Graph) (build : Build) (localState : Tree) : Nat → Tree
  | 0 => localState
  | depth+1 => fun i => build i (localState i) ((inputs g i).map (render g build localState depth))

theorem cleanStable (g : Graph) (build : Build) (old : Tree) (xs : List Change) (depth i : Nat)
    (quiet : i ∉ discover g (seeds xs)) :
    render g build old depth i = render g build (xs.foldl commit old) depth i := by
  have localEq : ∀ j, j ∉ discover g (seeds xs) → xs.foldl commit old j = old j := by
    intro j hj
    exact untouched xs old j (fun h => hj ((exactDiscovery _ _ _).mpr (.initial h)))
  induction depth generalizing i with
  | zero => exact (localEq i quiet).symm
  | succ d ih =>
    simp only [render,localEq i quiet]
    congr 1
    apply List.map_congr_left
    intro j hj
    obtain ⟨⟨a,b⟩,edge,h⟩ := List.mem_filterMap.mp hj
    simp at h
    obtain ⟨rfl,rfl⟩ := h
    apply ih
    intro mem
    exact quiet ((saturation g.length g (seeds xs) (by omega)).2 _ edge mem)

theorem discoveryComplete (g : Graph) (build : Build) (old : Tree) (xs : List Change) (depth : Nat) :
    incremental (render g build old depth) (render g build (xs.foldl commit old) depth)
      (fun i => (discover g (seeds xs)).contains i) =
    render g build (xs.foldl commit old) depth := by
  apply renderEquivalent
  intro i hi
  exact cleanStable g build old xs depth i (by simpa using hi)
end Dirty

namespace Dirty
-- Use the same worklist for mount, removal and dependent-list reordering.
-- A changed input list seeds its owner even if the old list was empty.
def topologySeeds (a b : Graph) : List Nat :=
  ((a ++ b).map Prod.snd).filter (fun i => inputs a i != inputs b i)

theorem indexed (g : Graph) (i j : Nat) (h : j ∈ inputs g i) : (j,i) ∈ g := by
  obtain ⟨⟨x,y⟩,mem,eq⟩ := List.mem_filterMap.mp h
  simp at eq
  obtain ⟨rfl,rfl⟩ := eq
  exact mem

theorem structuralSeed (a b : Graph) (i : Nat) (h : inputs a i ≠ inputs b i) :
    i ∈ topologySeeds a b := by
  refine List.mem_filter.mpr ⟨?_, by simp [h]⟩
  have one : (∃ j, j ∈ inputs a i) ∨ (∃ j, j ∈ inputs b i) := by
    cases ha : inputs a i <;> cases hb : inputs b i <;> simp_all
  rcases one with ⟨j,hj⟩ | ⟨j,hj⟩
  · exact List.mem_map.mpr ⟨(j,i),List.mem_append_left _ (indexed a i j hj),rfl⟩
  · exact List.mem_map.mpr ⟨(j,i),List.mem_append_right _ (indexed b i j hj),rfl⟩

def affected (a b : Graph) (xs : List Change) :=
  discover (a ++ b) (seeds xs ++ topologySeeds a b)

theorem topologyComplete (a b : Graph) (build : Build) (old : Tree) (xs : List Change) (depth : Nat) :
    incremental (render a build old depth) (render b build (xs.foldl commit old) depth)
      (fun i => (affected a b xs).contains i) =
    render b build (xs.foldl commit old) depth := by
  apply renderEquivalent
  intro i h
  have quiet : i ∉ affected a b xs := by simpa using h
  clear h
  have sat := saturation (a ++ b).length (a ++ b) (seeds xs ++ topologySeeds a b) (by omega)
  induction depth generalizing i with
  | zero =>
    exact (untouched xs old i (fun m => quiet (sat.1 (List.mem_append_left _ m)))).symm
  | succ depth ih =>
    have eq : inputs a i = inputs b i := by
      by_cases same : inputs a i = inputs b i
      · exact same
      · exact False.elim (quiet (sat.1 (List.mem_append_right _ (structuralSeed a b i same))))
    have localEq := untouched xs old i (fun m => quiet (sat.1 (List.mem_append_left _ m)))
    simp only [render,eq,localEq]
    congr 1
    apply List.map_congr_left
    intro j edge
    exact ih j (fun mem => quiet (sat.2 (j,i) (List.mem_append_right _ (indexed b i j edge)) mem))

-- Model one completed owner visit. During a pass the TS depth ordering
-- can choose any queued owner. Previously evaluated owners need no second visit.
structure Queue where
  waiting : List Nat
  done : List Nat

inductive Drain (g : Graph) : Queue → Queue → Prop where
  | stop (q) : Drain g q q
  | visit (q t : Queue) (i : Nat) (ready : i ∈ q.waiting)
      (already : i ∉ q.done)
      (pop : ∀ j ∈ q.waiting, j ≠ i → j ∈ t.waiting)
      (notify : ∀ j, (i,j) ∈ g → j ∈ t.waiting ∨ j ∈ q.done)
      (recorded : t.done = i :: q.done) {z} (later : Drain g t z) : Drain g q z

def queued (g : Graph) (q : Queue) : Prop :=
  ∀ i ∈ q.done, ∀ j, (i,j) ∈ g → j ∈ q.waiting ∨ j ∈ q.done

theorem drainInvariant (g : Graph) (q z : Queue) (steps : Drain g q z) (inv : queued g q) :
    queued g z ∧ ∀ i, i ∈ q.waiting ∨ i ∈ q.done → i ∈ z.waiting ∨ i ∈ z.done := by
  induction steps with
  | stop => exact ⟨inv,fun _ h => h⟩
  | visit q t i _ _ pop notify recorded _ ih =>
    have carry : ∀ j, j ∈ q.waiting ∨ j ∈ q.done → j ∈ t.waiting ∨ j ∈ t.done := by
      intro j hj
      rw [recorded]
      by_cases eq : j = i
      · simp [eq]
      · exact hj.elim (fun m => .inl (pop j m eq)) (fun m => .inr (List.mem_cons_of_mem _ m))
    have keep : queued g t := by
      intro j done k e
      rw [recorded] at done
      rcases List.mem_cons.mp done with eq | prior
      · subst j
        exact (notify k e).elim Or.inl (fun m => carry k (.inr m))
      · exact carry k (inv j prior k e)
    exact ⟨(ih keep).1, fun j h => (ih keep).2 j (carry j h)⟩

theorem queueComplete (g : Graph) (initial : List Nat) (z : Queue)
    (steps : Drain g ⟨initial,[]⟩ z) (empty : z.waiting = []) :
    discover g initial ⊆ z.done := by
  obtain ⟨inv,keep⟩ := drainInvariant g _ _ steps (by simp [queued])
  intro i hi
  have path := (exactDiscovery g initial i).mp hi
  clear hi
  induction path with
  | initial h => simpa [empty] using keep _ (.inl h)
  | next _ edge ih => simpa [empty] using inv _ ih _ edge
end Dirty

namespace Dirty
open Replay

theorem renderGate (backlog : Nat) (visible dirty pending recovering core host : Bool) :
    renderNow backlog visible dirty pending recovering core host = true ↔
      backlog = 0 ∧ visible ∧ dirty ∧ pending = false ∧ (recovering = false ∨ core ∧ host) := by
  simp [renderNow,and_assoc]

structure Ancestor where
  kind : Nat
  key : Nat
  path : Nat

def providerPath (kind key : Nat) (ancestors : List Ancestor) :=
  (ancestors.find? (fun a => nearestProvider a.kind kind a.key key)).map Ancestor.path

theorem shadowProvider (kind key : Nat) (before after : List Ancestor) (path : Nat)
    (unrelated : ∀ a ∈ before, a.kind ≠ kind ∨ a.key ≠ key) :
    providerPath kind key (before ++ ⟨kind,key,path⟩ :: after) = some path := by
  induction before with
  | nil => simp [providerPath,nearestProvider]
  | cons x xs ih =>
    have skip : nearestProvider x.kind kind x.key key = false := by
      rcases unrelated x (by simp) with h | h <;> simp [nearestProvider,h]
    specialize ih (fun a mem => unrelated a (List.mem_cons_of_mem _ mem))
    simpa [providerPath,skip] using ih

-- Frame paths and provider keys are interned without collisions. Empty
-- read lists represent either a component with no reads or an unmount.
structure Index where
  reads : Nat → List Nat
  consumers : Nat → Nat → Bool

def coherent (s : Index) := ∀ owner p, s.consumers p owner = true ↔ p ∈ s.reads owner

def publishFrame (s : Index) (change : Nat × List Nat) : Index :=
  let (owner,reads) := change
  { reads := fun i => if i = owner then reads else s.reads i
    consumers := fun p i =>
      let removed := (s.reads owner).foldl
        (fun b r => unbindConsumer b (i == owner) (r == p)) (s.consumers p i)
      reads.foldl (fun b r => bindConsumer b (i == owner) (r == p)) removed }

theorem registerAll (xs : List Nat) (p : Nat) (same b : Bool) :
    xs.foldl (fun v r => bindConsumer v same (r == p)) b =
      (b || (same && xs.contains p)) := by
  induction xs generalizing b with
  | nil => simp
  | cons x xs ih =>
    rw [List.foldl_cons,ih]
    by_cases h : x = p
    · cases same <;> simp [bindConsumer,h]
    · cases same <;> simp [bindConsumer,h,Ne.symm h]

theorem unregisterAll (xs : List Nat) (p : Nat) (same b : Bool) :
    xs.foldl (fun v r => unbindConsumer v same (r == p)) b =
      (b && !(same && xs.contains p)) := by
  induction xs generalizing b with
  | nil => simp
  | cons x xs ih =>
    rw [List.foldl_cons,ih]
    by_cases h : x = p
    · cases same <;> simp [unbindConsumer,h]
    · cases same <;> simp [unbindConsumer,h,Ne.symm h]

theorem indexComplete (s : Index) (changes : List (Nat × List Nat)) (ok : coherent s) :
    coherent (changes.foldl publishFrame s) := by
  induction changes generalizing s with
  | nil => exact ok
  | cons change xs ih =>
    apply ih
    intro i p
    simp only [publishFrame,registerAll,unregisterAll]
    by_cases h : i = change.1
    · subst i
      simp [ok _ _]
    · simp [h,ok _ _]

def subscribers (s : Index) (owners : List Nat) (p : Nat) : List Nat :=
  owners.filter (s.consumers p)

theorem notifyAll (s : Index) (owners : List Nat) (p i : Nat)
    (changes : List (Nat × List Nat)) (ok : coherent s) (live : i ∈ owners) :
    let next := changes.foldl publishFrame s
    i ∈ subscribers next owners p ↔ p ∈ next.reads i := by
  simp [subscribers,live,indexComplete s changes ok i p]

theorem consumerDrain (s : Index) (owners : List Nat) (p i : Nat) (g : Graph)
    (changes : List (Nat × List Nat)) (ok : coherent s) (live : i ∈ owners)
    (read : p ∈ (changes.foldl publishFrame s).reads i) (z : Queue)
    (steps : Drain g ⟨subscribers (changes.foldl publishFrame s) owners p,[]⟩ z)
    (empty : z.waiting = []) :
    i ∈ z.done := by
  apply queueComplete _ _ _ steps empty
  exact (exactDiscovery _ _ _).mpr (.initial ((notifyAll s owners p i changes ok live).mpr read))
end Dirty
