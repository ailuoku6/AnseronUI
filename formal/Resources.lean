import Std

namespace Resources

-- Each handle denotes one acquisition site within a single owner activation.
inductive Event where
  | acquire (id : Nat)
  | release (id : Nat)
  | use (id : Nat)
  | escape (id : Nat)

abbrev Trace := List Event

def step (live : List Nat) : Event → Option (List Nat)
  | .acquire i => if i ∈ live then none else some (i :: live)
  | .release i => if i ∈ live then some (live.erase i) else none
  | .use i => if i ∈ live then some live else none
  | .escape _ => none

def run (live : List Nat) : Trace → Option (List Nat)
  | [] => some live
  | e :: es => (step live e).bind (fun next => run next es)

theorem compose (a b : Trace) (live : List Nat) :
    run live (a ++ b) = (run live a).bind (fun next => run next b) := by
  induction a generalizing live with
  | nil => rfl
  | cons e es ih => cases h : step live e <;> simp [run, h, ih]

theorem doubleRelease (live : List Nat) (i : Nat) (h : live.Nodup) :
    run live [.release i, .release i] = none := by
  have absent := List.Nodup.not_mem_erase (a := i) h
  by_cases m : i ∈ live <;> simp [run, step, m, absent]

theorem afterRelease (live : List Nat) (i : Nat) (h : live.Nodup) :
    run live [.release i, .use i] = none := by
  have absent := List.Nodup.not_mem_erase (a := i) h
  by_cases m : i ∈ live <;> simp [run, step, m, absent]

theorem noEscape (live : List Nat) (before rest : Trace) (i : Nat) :
    run live (before ++ .escape i :: rest) = none := by
  rw [compose]
  cases run live before <;> rfl

theorem wrongHandle (i j : Nat) (different : i ≠ j) :
    run [] [.acquire i, .release j] = none := by
  simp [run, step, Ne.symm different]

def check (paths : List Trace) : Bool :=
  paths.all fun path => run [] path == some []

-- An arbitrary finite sequence of rerenders may take different branches.
def Safe (paths : List Trace) : Prop :=
  ∀ history : List Trace, (∀ path ∈ history, path ∈ paths) → run [] history.flatten = some []

theorem certify (paths : List Trace) (valid : check paths = true) : Safe paths := by
  intro history
  induction history with
  | nil => intro; rfl
  | cons path tail ih =>
    intro included
    have ok : run [] path = some [] :=
      eq_of_beq ((List.all_eq_true.mp valid) path (included path (by simp)))
    rw [List.flatten_cons, compose, ok]
    exact ih (fun p hp => included p (by simp [hp]))

theorem everyExit (paths : List Trace) (safe : Safe paths) (path : Trace) (h : path ∈ paths) :
    run [] path = some [] := by
  simpa using safe [path] (by simpa using h)

-- A rejected owner must include the exact failing path in its certificate.
def Violates (paths : List Trace) (index : Nat) : Prop :=
  ¬ Safe paths ∧ ∃ path, paths[index]? = some path ∧ run [] path ≠ some []

theorem reject (paths : List Trace) (index : Nat)
    (bad : (paths[index]?.bind (run []) != some []) = true)
    (existsPath : index < paths.length) : Violates paths index := by
  let path := paths[index]
  have found : paths[index]? = some path := List.getElem?_eq_getElem existsPath
  have invalid : run [] path ≠ some [] := by
    intro ok
    simp [found, ok] at bad
  exact ⟨fun safe => invalid (everyExit paths safe path (List.getElem_mem existsPath)),
    path, found, invalid⟩

end Resources
