import Std
set_option autoImplicit false

namespace Business

-- JS remainder has the sign of the dividend, including for a negative divisor.
def remainder (x d : Int) := if x < 0 then -((-x) % d) else x % d

theorem remainderCorrect (x d : Int) : remainder x d = x.tmod d := by
  unfold remainder
  split
  · rw [← Int.tmod_eq_emod_of_nonneg (by omega), Int.neg_tmod, Int.neg_neg]
  · exact (Int.tmod_eq_emod_of_nonneg (by omega)).symm

-- Interval side conditions for variable-by-variable multiplication. All
-- endpoints are supplied by the frontend and rechecked by the kernel.
theorem product (x y a b c d : Int) (hx : a ≤ x ∧ x ≤ b) (hy : c ≤ y ∧ y ≤ d) :
    min (min (a*c) (a*d)) (min (b*c) (b*d)) ≤ x*y ∧
    x*y ≤ max (max (a*c) (a*d)) (max (b*c) (b*d)) := by
  have scale (z : Int) : min (z*c) (z*d) ≤ z*y ∧ z*y ≤ max (z*c) (z*d) := by
    by_cases h : 0 ≤ z
    · have := Int.mul_le_mul_of_nonneg_left hy.1 h
      have := Int.mul_le_mul_of_nonneg_left hy.2 h
      omega
    · have := Int.mul_le_mul_of_nonpos_left (a := z) (by omega) hy.1
      have := Int.mul_le_mul_of_nonpos_left (a := z) (by omega) hy.2
      omega
  have := scale a
  have := scale b
  by_cases h : 0 ≤ y
  · have := Int.mul_le_mul_of_nonneg_right hx.1 h
    have := Int.mul_le_mul_of_nonneg_right hx.2 h
    omega
  · have := Int.mul_le_mul_of_nonpos_right (c := y) hx.1 (by omega)
    have := Int.mul_le_mul_of_nonpos_right (c := y) hx.2 (by omega)
    omega

variable {S E : Type}

-- The safety predicate includes arithmetic checks and transition contracts.
-- Each prefix, including the empty trace, must satisfy the invariant.
def trace (inv : S → Prop) (step : S → E → S) (safe : S → E → Prop) :
    S → List E → Prop
  | s, [] => inv s
  | s, e :: es => inv s ∧ safe s e ∧ trace inv step safe (step s e) es

theorem history (inv : S → Prop) (valid : E → Prop) (step : S → E → S)
    (safe : S → E → Prop) (initial : S)
    (start : inv initial)
    (preserve : ∀ s e, inv s → valid e → safe s e ∧ inv (step s e)) :
    ∀ events : List E, (∀ e ∈ events, valid e) → trace inv step safe initial events := by
  intro events
  induction events generalizing initial with
  | nil => exact fun _ => start
  | cons e es ih =>
    intro allowed
    obtain ⟨h,next⟩ := preserve initial e start (allowed e (by simp))
    exact ⟨start,h,ih _ next (fun x hx => allowed x (List.mem_cons_of_mem _ hx))⟩

end Business
