import Std
set_option autoImplicit false

-- Typed projection of TS conditions, with explicit failure for a read
-- through a missing receiver. Leaves denote values at the branch entry.
namespace TS
inductive NumberTerm where
  | value (n : Nat)
  | field (present : Bool) (n : Nat)
  | add (a b : NumberTerm)

def number : NumberTerm → Option Nat
  | .value n => some n
  | .field present n => if present then some n else none
  | .add l r => do return (← number l) + (← number r)

inductive Condition where
  | value (b : Bool)
  | field (present b : Bool)
  | neg (c : Condition)
  | andThen (a b : Condition)
  | orElse (a b : Condition)
  | boolNe (a b : Condition)
  | strictEq (a b : NumberTerm)
  | strictNe (a b : NumberTerm)
  | lt (a b : NumberTerm)
  | le (a b : NumberTerm)
  | gt (a b : NumberTerm)
  | ge (a b : NumberTerm)

def eval : Condition → Option Bool
  | .value b => some b
  | .field present b => if present then some b else none
  | .neg c => do return !(← eval c)
  | .andThen a b => do if ← eval a then eval b else return false
  | .orElse a b => do if ← eval a then return true else eval b
  | .boolNe a b => do return decide ((← eval a) ≠ (← eval b))
  | .strictEq a b => do return decide ((← number a) = (← number b))
  | .strictNe a b => do return decide ((← number a) ≠ (← number b))
  | .lt a b => do return decide ((← number a) < (← number b))
  | .le a b => do return decide ((← number a) ≤ (← number b))
  | .gt a b => do return decide ((← number a) > (← number b))
  | .ge a b => do return decide ((← number a) ≥ (← number b))
end TS
