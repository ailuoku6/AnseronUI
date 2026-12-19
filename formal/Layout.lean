import Replay
set_option autoImplicit false
open Replay

namespace Layout
abbrev Index := Nat → Nat

def prefixSum (height : Index) : Nat → Nat
  | 0 => 0
  | i+1 => prefixSum height i + height i

theorem monotonic (h : Index) (i j : Nat) (le : i ≤ j) : prefixSum h i ≤ prefixSum h j := by
  induction j with
  | zero => have : i = 0 := by omega
            simp [this]
  | succ j ih =>
    by_cases eq : i = j+1
    · simp [eq]
    · rw [prefixSum]
      have := ih (by omega)
      omega

theorem measurement (g k delta half : Nat) (finite negative : Bool) :
    (rejectMeasure g k finite negative = false ↔ g = k ∧ finite ∧ negative = false) ∧
    (negligible delta half = false ↔ half ≤ delta) := by
  simp [rejectMeasure,negligible,and_assoc]

theorem updatePrefix (h : Index) (row value n : Nat) :
    prefixSum (fun i => if i = row then value else h i) n + (if row < n then h row else 0) =
    prefixSum h n + (if row < n then value else 0) := by
  induction n with
  | zero => simp [prefixSum]
  | succ i ih =>
    simp only [prefixSum]
    by_cases he : i = row
    · subst i; simp at ih; simp [ih,Nat.add_right_comm]
    · by_cases lt : row < i <;> simp [he, lt, show (row < i+1) = (row < i) by apply propext; omega] at * <;> omega

-- Each Fenwick block contains exactly the interval (parent i, i].
def query (parent tree : Index) (decreases : ∀ i, 0 < i → parent i < i) (i : Nat) : Nat :=
  if _ : 0 < i then query parent tree decreases (parent i) + tree i else 0
termination_by i
decreasing_by exact decreases i (by assumption)

theorem offsetCorrect (h parent tree : Index) (dec : ∀ i, 0 < i → parent i < i)
    (blocks : ∀ i, 0 < i → prefixSum h (parent i) + tree i = prefixSum h i) (i : Nat) :
    query parent tree dec i = prefixSum h i := by
  induction i using Nat.strongRecOn with
  | ind i ih =>
    rw [query]
    split
    · rename_i hi
      rw [ih (parent i) (dec _ hi),blocks i hi]
    · have : i = 0 := by omega
      simp [this,prefixSum]

-- Binary lifting at bit 2^d. Aligned blocks have right endpoint (2k+1)*2^d.
def Blocks (h tree : Index) (n : Nat) : Prop :=
  ∀ k d : Nat, k * 2^(d+1) + 2^d ≤ n →
    prefixSum h (k * 2^(d+1)) + tree (k * 2^(d+1) + 2^d) =
      prefixSum h (k * 2^(d+1) + 2^d)

def Maximal (h : Index) (n x i : Nat) : Prop :=
  i ≤ n ∧ prefixSum h i ≤ x ∧ ∀ j, j ≤ n → prefixSum h j ≤ x → j ≤ i

theorem searchInvariant (h tree : Index) (n x : Nat) (blocks : Blocks h tree n)
    (d k i : Nat) (aligned : i = k * 2^d) (inside : i ≤ n) (lo : prefixSum h i ≤ x)
    (hi : ∀ j, j ≤ n → prefixSum h j ≤ x → j < i + 2^d) :
    Maximal h n x (search tree n x d i (prefixSum h i)) := by
  induction d generalizing i k with
  | zero =>
    refine ⟨inside, lo, ?_⟩
    intro j hj hx
    have hbound := hi j hj hx
    simp [search] at *
    omega
  | succ d ih =>
    have block : i + 2^d ≤ n → prefixSum h i + tree (i + 2^d) = prefixSum h (i + 2^d) := by
      rw [aligned]
      exact blocks k d
    have eq : i = k * 2 * 2^d := by rw [aligned,Nat.pow_succ,Nat.mul_comm (2^d),Nat.mul_assoc]
    rw [search]
    split
    · rename_i step
      simp [advance] at step
      rw [block step.1] at step ⊢
      apply ih (k*2+1) _ (by rw [Nat.add_mul, Nat.one_mul, ← eq]) step.1 step.2
      intro j hn hx
      have hj := hi j hn hx
      rw [Nat.pow_succ] at hj
      omega
    · rename_i step
      apply ih (k*2) i eq inside lo
      intro j hn hx
      apply Nat.lt_of_not_ge
      intro bad
      have m := monotonic h _ _ bad
      have inner : i + 2^d ≤ n := by omega
      simp [advance,inner,block inner, Nat.le_trans m hx] at step

theorem searchCorrect (h tree : Index) (n x d : Nat) (blocks : Blocks h tree n) (width : n < 2^d) :
    Maximal h n x (search tree n x d 0 0) := by
  exact searchInvariant h tree n x blocks d 0 0 (by simp) (by omega)
    (by simp [prefixSum]) (by intro j hj _; omega)

theorem visibleRows (h tree : Index) (n x viewport overscan d : Nat) (blocks : Blocks h tree n)
    (width : n < 2^d) (positive : 0 < viewport) (i : Nat) (inside : i < n)
    (visible : prefixSum h i < x + viewport ∧ x < prefixSum h (i+1)) :
    let row := fun t => clampRow (search tree n t d 0 0) n
    let w := window row n x viewport overscan
    w.1 ≤ i ∧ i < w.2 ∧ w.2 ≤ n := by
  have lower := searchCorrect h tree n (x-overscan) d blocks width
  have upper := searchCorrect h tree n (x+viewport+overscan) d blocks width
  have right := upper.2.2 i (by omega) (by omega)
  have left : search tree n (x-overscan) d 0 0 ≤ i := by
    apply Nat.le_of_not_lt
    intro bad
    have := monotonic h (i+1) _ bad
    have := lower.2.1
    omega
  have nz : 0 < n := by omega
  simp [window, emptyRange, nz, Nat.not_le_of_lt positive, clampRow]
  omega

theorem emptyWindow (row : Index) (n x v s : Nat) :
    window row 0 x v s = (0,0) ∧ window row n x 0 s = (0,0) := by
  simp [window,emptyRange]
end Layout
