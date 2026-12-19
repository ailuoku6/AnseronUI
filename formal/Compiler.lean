import Std
set_option autoImplicit false

namespace Translation
-- A context is an ordered syntax tree with holes. Tags, attributes,
-- closures and children are interned in the per-file descriptor table.
-- α may be syntax or a suspended computation. Constructing a closure
-- does not run its body, and a branch can choose which operand to force.
inductive Source where
  | context (id : Nat)
  | jsx (id : Nat)
  deriving DecidableEq

inductive Forest where
  | nil
  | cons (op : Source) (operands siblings : Forest)

inductive Target where
  | context (id arity : Nat)
  | call (id arity : Nat)
  deriving DecidableEq

structure Semantics (α : Type) where
  context : Nat → List α → α
  element : Nat → List α → α

variable {α : Type}

def width : Forest → Nat
  | .nil => 0
  | .cons _ _ tail => width tail + 1

def sourceOp (s : Semantics α) : Source → List α → α
  | .context i => s.context i
  | .jsx i => s.element i

def interpret (s : Semantics α) : Forest → List α
  | .nil => []
  | .cons op args rest => sourceOp s op (interpret s args) :: interpret s rest

def emit : Source → Nat → Target
  | .context i => .context i
  | .jsx i => .call i

-- Continuation-passing lowering avoids concatenating partial programs.
def compile : Forest → List Target → List Target
  | .nil, k => k
  | .cons op args rest, k => compile args (emit op (width args) :: compile rest k)

def invoke (f : List α → α) (n : Nat) (stack : List α) : Option (List α) :=
  if n ≤ stack.length then some (f (stack.take n).reverse :: stack.drop n)
  else none

def execute (s : Semantics α) (stack : List α) : Target → Option (List α)
  | .context i n => invoke (s.context i) n stack
  | .call i n => invoke (s.element i) n stack

def run (s : Semantics α) : List Target → List α → Option (List α)
  | [], stack => some stack
  | op :: rest, stack => (execute s stack op).bind (run s rest)

theorem arity (s : Semantics α) (t : Forest) :
    (interpret s t).length = width t := by
  induction t <;> simp_all [interpret,width]

theorem popOperands (s : Semantics α) (op : Source) (args stack : List α) :
    execute s (args.reverse ++ stack) (emit op args.length) =
      some (sourceOp s op args :: stack) := by
  cases op <;> simp [execute,emit,invoke,sourceOp]

-- No agreement hypothesis. For all trees, arbitrary incoming stacks and
-- program suffixes, compiled code leaves the operands in exactly the right order.
theorem simulation (s : Semantics α) (t : Forest) (k : List Target) (stack : List α) :
    run s (compile t k) stack = run s k ((interpret s t).reverse ++ stack) := by
  induction t generalizing k stack with
  | nil => simp [compile,interpret]
  | cons op args rest ia ir =>
    rw [compile,ia,run,← arity s args,popOperands]
    simp only [Option.bind_some, interpret,List.reverse_cons,List.append_assoc,List.singleton_append]
    exact ir _ _

theorem preserves (s : Semantics α) (t : Forest) :
    run s (compile t []) [] = some (interpret s t).reverse := by
  simp [simulation,run]

-- The only per-artifact obligation is that the *independently decoded*
-- lowerTSX output is exactly the program emitted by the verified lowering.
theorem certified (s : Semantics α) (t : Forest) (out : List Target)
    (matchesCode : compile t [] = out) :
    run s out [] = some (interpret s t).reverse := by
  rw [← matchesCode, preserves]
end Translation

namespace Translation

-- Template plan specialization. Static values occupy the plan, dynamic
-- values and structural child slots occupy the input vector in source order.
inductive Field (α β : Type) where
  | fixed (name : Nat) (value : α)
  | dynamic (name : Nat) (expr : β)

inductive Slot (α : Type) where
  | fixed (name : Nat) (value : α)
  | input (name : Nat)

variable {α β σ : Type}

def plan : List (Field α β) → List (Slot α)
  | [] => []
  | .fixed n v :: rest => .fixed n v :: plan rest
  | .dynamic n _ :: rest => .input n :: plan rest

def expressions : List (Field α β) → List β
  | [] => []
  | .fixed _ _ :: rest => expressions rest
  | .dynamic _ x :: rest => x :: expressions rest

def instantiate : List (Slot α) → List α → Option (List (Nat × α) × List α)
  | [], xs => some ([],xs)
  | .fixed k v :: rest, xs => do
    let (fields,remaining) ← instantiate rest xs
    return ((k,v)::fields,remaining)
  | .input _ :: _, [] => none
  | .input k :: rest, v::xs => do
    let (fields,remaining) ← instantiate rest xs
    return ((k,v)::fields,remaining)

-- Both interpreters thread a heap through evaluation. On a throw, the
-- resulting heap and reason are preserved and later expressions do not run.
abbrev Eval (α β σ : Type) := β → σ → σ × Except α α

def evalInputs (ev : Eval α β σ) : List β → σ → σ × Except α (List α)
  | [], s => (s,.ok [])
  | x::xs,s =>
    match ev x s with
    | (t,.error e) => (t,.error e)
    | (t,.ok v) =>
      let (u,r) := evalInputs ev xs t
      (u,r.map (v :: ·))

def evalFields (ev : Eval α β σ) : List (Field α β) → σ → σ × Except α (List (Nat × α))
  | [],s => (s,.ok [])
  | .fixed n v :: xs,s =>
    let (t,r) := evalFields ev xs s
    (t,r.map ((n,v) :: ·))
  | .dynamic n x :: xs,s =>
    match ev x s with
    | (t,.error e) => (t,.error e)
    | (t,.ok v) =>
      let (u,r) := evalFields ev xs t
      (u,r.map ((n,v) :: ·))

def evalPlan (ev : Eval α β σ) (p : List (Slot α)) (xs : List β) (s : σ) :
    Option (σ × Except α (List (Nat × α))) :=
  match evalInputs ev xs s with
  | (t,.error e) => some (t,.error e)
  | (t,.ok vs) =>
    match instantiate p vs with
    | some (fields,[]) => some (t,.ok fields)
    | _ => none

theorem specializeFields (ev : Eval α β σ) (fs : List (Field α β)) (s : σ) :
    evalPlan ev (plan fs) (expressions fs) s = some (evalFields ev fs s) := by
  induction fs generalizing s with
  | nil => rfl
  | cons f fs ih =>
    have extend (t : σ) (n : Nat) (v : α) :
        evalPlan ev (Slot.fixed n v :: plan fs) (expressions fs) t =
        some ((evalFields ev fs t).1,(evalFields ev fs t).2.map ((n,v) :: ·)) := by
      specialize ih t
      unfold evalPlan at *
      cases h : evalInputs ev (expressions fs) t with
      | mk u r =>
        cases r with
        | error => simp [h] at ih; rw [← ih]; simp [Except.map]
        | ok vs =>
          cases k : instantiate (plan fs) vs with
          | none => simp [h,k] at ih
          | some z =>
            rcases z with ⟨fields,rest⟩
            cases rest <;> simp [h,k] at ih
            rw [← ih]
            simp [instantiate,k,Except.map]
    cases f with
    | fixed n v => exact extend s n v
    | dynamic n x =>
      simp only [plan,expressions,evalFields]
      cases h : ev x s with
      | mk t r =>
        cases r with
        | error e => simp [evalPlan,evalInputs,h]
        | ok v =>
          specialize extend t n v
          simp only
          rw [← extend]
          unfold evalPlan
          rw [evalInputs,h]
          simp only
          cases evalInputs ev (expressions fs) t with
          | mk u r => cases r <;> rfl
end Translation
