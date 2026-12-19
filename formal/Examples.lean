import Jobs

-- Executable regression fixtures. These do not participate in the proofs.
namespace Regression
open JS Jobs

def basic : Runtime where
  typeError := .symbol 99
  promiseId := fun _ => none
  call := fun _ v h => (h,.normal v)
  getter := fun _ _ _ h => (h,.raised (.symbol 1))
  callable := fun _ => some 4
  callThen := fun _ _ _ h =>
    (h,[.fulfilled (.bigint 7),.rejected (.symbol 2)],.raised (.symbol 3))

def check : List Bool :=
  let k := Key.str [120]
  let p := (alloc {} {own := replace (fun _ => none) k (some (.data (.bigint 5) true true true))}).2
  let (i,h) := alloc p {proto := some 1}
  let own := (put basic.getter .null i k (.bigint 6) h).1
  let deleted := (remove .null i k own).1
  let abrupt := runScoped 9 (fun s => (s,.raised .null)) h
  let thenKey := Key.str [116,104,101,110]
  let make := fun d => (alloc {} {own := replace (fun _ => none) thenKey (some d)}).2
  let bad := assimilate basic {heap := make (.accessor (some 3) none true true)} 0 1
  let queued := assimilate basic {heap := make (.data (.ref 2) true true true), tasks := [.timer 1 0], timers := fun _ => some 0} 0 1
  let after := tick basic queued
  let nested := {basic with callThen := fun _ receiver _ heap =>
    if receiver = 1 then (heap,[.fulfilled (.ref 2),.rejected .null],.raised .null)
    else (heap,[.fulfilled (.bigint 8)],.normal .undef)}
  let next := alloc queued.heap {own := replace (fun _ => none) thenKey (some (.data (.ref 2) true true true))}
  let adopting := tick nested {queued with heap := next.2}
  let finished := tick nested (deliver nested 0 0 adopting (.rejected .null))
  [sameValue (.number 0) (.number 0x8000000000000000),
   strictEqual (.number 0) (.number 0x8000000000000000),
   sameValue (.number 0x7ff8000000000000) (.number 0xfff8000000000001),
   strictEqual (.number 0x7ff8000000000000) (.number 0xfff8000000000001),
   decide ((get basic.getter .null i k own).2 = .normal (.bigint 6)),
   decide ((get basic.getter .null i k deleted).2 = .normal (.bigint 5)),
   decide (abrupt.1.scope = h.scope ∧ abrupt.2 = .raised .null),
   decide (bad.promises 0 = .done (.rejected (.symbol 1))),
   decide (after.promises 0 = .done (.fulfilled (.bigint 7))),
   decide (after.fired = [] ∧ (tick basic after).fired = [1]),
   decide (([1,2,3].foldl (acquire 0) (fun _ => 0,[])).2 = [1]),
   decide (finished.promises 0 = .done (.fulfilled (.bigint 8)))]

end Regression

def main : IO Unit := IO.println Regression.check
