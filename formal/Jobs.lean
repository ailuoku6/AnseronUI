import Memory
set_option autoImplicit false
namespace Jobs
open JS

inductive Outcome where
  | fulfilled (value : Value)
  | rejected (reason : Value)
  deriving DecidableEq, Repr

structure Reaction where
  child : Nat
  forward : Option Nat := none
  success : Option Nat := none
  failure : Option Nat := none
  deriving DecidableEq, Repr

inductive Status where
  | waiting (listeners : List Reaction)
  | following (source : Nat) (listeners : List Reaction)
  | assimilating (ticket : Nat) (listeners : List Reaction)
  | done (result : Outcome)
  deriving DecidableEq, Repr

inductive Job where
  | reaction (listener : Reaction) (result : Outcome)
  | adopt (target source : Nat)
  | resolve (target : Nat) (result : Outcome)
  | thenable (id ticket receiver fn : Nat)
  | timer (id scope : Nat)
  | flush
  deriving DecidableEq, Repr

structure Loop where
  heap : Heap := {}
  nextTicket : Nat := 0
  promises : Nat → Status := fun _ => .waiting []
  micro : List Job := []
  tasks : List Job := []
  timers : Nat → Option Nat := fun _ => none
  fired : List Nat := []
  disposed : Bool := false
  work : Bool := false
  flushing : Bool := false

def register (s : Loop) (id : Nat) (r : Reaction) : Loop :=
  match s.promises id with
  | .waiting rs => {s with promises := replace s.promises id (.waiting (rs ++ [r]))}
  | .following p rs => {s with promises := replace s.promises id (.following p (rs ++ [r]))}
  | .assimilating t rs => {s with promises := replace s.promises id (.assimilating t (rs ++ [r]))}
  | .done v => {s with micro := s.micro ++ [.reaction r v]}

def settle (s : Loop) (id : Nat) (v : Outcome) (source : Option Nat := none) : Loop :=
  let commit := fun rs : List Reaction =>
    {s with promises := replace s.promises id (.done v)
            micro := s.micro ++ rs.map (fun r => .reaction r v)}
  match s.promises id, source with
  | .waiting rs, none => commit rs
  | .following p rs, some q => if p = q then commit rs else s
  | _, _ => s

-- Promise-valued resolution locks out independent resolve/reject attempts
-- immediately. Adopting the other promise is a separate job.
def follow (s : Loop) (id p : Nat) (typeError : Value) : Loop :=
  match s.promises id with
  | .waiting rs =>
    if id = p then settle s id (.rejected typeError)
    else {s with promises := replace s.promises id (.following p rs)
                 micro := s.micro ++ [.adopt id p]}
  | _ => s

theorem firstWins (s : Loop) (i : Nat) (v w : Outcome) (rs : List Reaction)
    (h : s.promises i = .waiting rs) :
    settle (settle s i v) i w = settle s i v ∧
    (settle s i v).micro = s.micro ++ rs.map (fun r => .reaction r v) := by
  simp [settle,h,replace]

theorem locked (s : Loop) (i p : Nat) (err : Value) (v : Outcome) (rs : List Reaction)
    (h : s.promises i = .waiting rs) (ne : i ≠ p) :
    settle (follow s i p err) i v = follow s i p err ∧
    (follow s i p err).micro = s.micro ++ [.adopt i p] := by
  simp [follow,settle,replace,h,ne]

theorem selfReject (s : Loop) (i : Nat) (rs : List Reaction) (err : Value)
    (h : s.promises i = .waiting rs) :
    (follow s i i err).promises i = .done (.rejected err) := by
  simp [follow,settle,replace,h]

theorem lateThen (s : Loop) (i : Nat) (r : Reaction) (v : Outcome)
    (h : s.promises i = .done v) :
    (register s i r).micro = s.micro ++ [.reaction r v] ∧
    (register s i r).promises = s.promises := by simp [register,h]

-- A forwarder has a source token. Ordinary then reactions have fresh children.
def handler (r : Reaction) (v : Outcome) : Option Nat × Value :=
  match v with
  | .fulfilled x => (r.success,x)
  | .rejected x => (r.failure,x)

structure Runtime where
  call : Nat → Value → Run
  promiseId : Value → Option Nat
  typeError : Value
  getter : Call
  callable : Value → Option Nat
  -- Synchronous calls of the resolving functions in execution order.
  -- A fulfilled argument can itself be a promise or a foreign thenable.
  callThen : Nat → Nat → Nat → Heap → Heap × List Outcome × Completion

def readThen (rt : Runtime) (receiver : Nat) :=
  get rt.getter rt.typeError receiver (.str [116,104,101,110])

def assimilate (rt : Runtime) (s : Loop) (i receiver : Nat) : Loop :=
  match s.promises i with
  | .waiting rs =>
    let (h,c) := readThen rt receiver s.heap
    let t := {s with heap := h}
    match c with
    | .raised err => settle t i (.rejected err)
    | .normal value =>
      match rt.callable value with
      | none => settle t i (.fulfilled (.ref receiver))
      | some fn =>
        {t with promises := replace s.promises i (.assimilating s.nextTicket rs)
                nextTicket := s.nextTicket + 1
                micro := s.micro ++ [.thenable i s.nextTicket receiver fn]}
    | _ => settle t i (.rejected rt.typeError)
  | _ => s

-- Resolve a user-supplied value. Each new thenable queues a separate
-- microtask and receives a fresh pair of resolving functions.
def resolveValue (rt : Runtime) (s : Loop) (i : Nat) : Outcome → Loop
  | .rejected e => settle s i (.rejected e)
  | .fulfilled (.ref obj) =>
    match rt.promiseId (.ref obj) with
    | some p => follow s i p rt.typeError
    | none => assimilate rt s i obj
  | .fulfilled x => settle s i (.fulfilled x)

def deliver (rt : Runtime) (i token : Nat) (s : Loop) (v : Outcome) : Loop :=
  match s.promises i with
  | .assimilating t rs =>
    if token = t then resolveValue rt {s with promises := replace s.promises i (.waiting rs)} i v else s
  | _ => s

def invokeThen (rt : Runtime) (s : Loop) (i token receiver fn : Nat) : Loop :=
  let (h,calls,completion) := rt.callThen fn receiver token s.heap
  let t := calls.foldl (deliver rt i token) {s with heap := h}
  match completion with
  | .raised e => deliver rt i token t (.rejected e)
  | _ => t

theorem throwingGetter (rt : Runtime) (s : Loop) (i receiver : Nat) (rs : List Reaction)
    (err : Value) (h : Heap) (wait : s.promises i = .waiting rs)
    (bad : readThen rt receiver s.heap = (h,.raised err)) :
    assimilate rt s i receiver = settle {s with heap := h} i (.rejected err) := by
  simp [assimilate,wait,bad]

theorem deferThen (rt : Runtime) (s : Loop) (i receiver fn : Nat) (rs : List Reaction)
    (v : Value) (h : Heap) (wait : s.promises i = .waiting rs)
    (read : readThen rt receiver s.heap = (h,.normal v)) (ok : rt.callable v = some fn) :
    let t := assimilate rt s i receiver
    t.micro = s.micro ++ [.thenable i s.nextTicket receiver fn] ∧
    t.promises i = .assimilating s.nextTicket rs ∧ s.nextTicket < t.nextTicket ∧
    ∀ out, settle t i out = t := by
  simp [assimilate,wait,read,ok,settle,replace]

theorem staleTicket (rt : Runtime) (s : Loop) (i a b : Nat) (rs : List Reaction) (v : Outcome)
    (wait : s.promises i = .assimilating b rs) (wrong : a ≠ b) :
    deliver rt i a s v = s := by simp [deliver,wait,wrong]

theorem tokenConsumed (rt : Runtime) (s : Loop) (i token : Nat) (rs : List Reaction)
    (v : Outcome) (wait : s.promises i = .assimilating token rs)
    (fresh : token ≠ s.nextTicket) :
    ∀ w, deliver rt i token (deliver rt i token s v) w = deliver rt i token s v := by
  have consumes (t : Loop) (waiting : t.promises i = .waiting rs)
      (free : token ≠ t.nextTicket) (listeners : List Reaction) :
      (resolveValue rt t i v).promises i ≠ .assimilating token listeners := by
    cases v with
    | rejected => simp [resolveValue,settle,waiting,replace]
    | fulfilled x =>
      cases x <;> simp [resolveValue,settle,waiting,replace]
      split
      · simp only [follow,waiting]
        split <;> simp [settle,waiting,replace]
      · simp only [assimilate,waiting]
        split
        all_goals try split
        all_goals simp [settle,waiting,replace,Ne.symm free]
  intro w
  have gone (listeners : List Reaction) :
      (deliver rt i token s v).promises i ≠ .assimilating token listeners := by
    rw [deliver,wait]
    simp only [if_true]
    exact consumes {s with promises := replace s.promises i (.waiting rs)} (by simp [replace]) fresh _
  rw [deliver]
  split
  · rename_i t rs' h
    by_cases same : token = t
    · subst t; exact False.elim (gone rs' h)
    · rw [if_neg same]
  · rfl

theorem nestedThenable (rt : Runtime) (s : Loop) (i token obj fn : Nat)
    (rs : List Reaction) (h : Heap) (v : Value)
    (wait : s.promises i = .assimilating token rs)
    (fresh : token < s.nextTicket)
    (foreignObj : rt.promiseId (.ref obj) = none)
    (read : readThen rt obj s.heap = (h,.normal v)) (ok : rt.callable v = some fn) :
    let t := deliver rt i token s (.fulfilled (.ref obj))
    t.micro = s.micro ++ [.thenable i s.nextTicket obj fn] ∧
    t.promises i = .assimilating s.nextTicket rs ∧
    ∀ later, deliver rt i token t later = t := by
  refine ⟨?_,?_,tokenConsumed rt s i token rs _ wait (Nat.ne_of_lt fresh)⟩
  all_goals simp [deliver,wait,resolveValue,foreignObj,assimilate,replace,read,ok]

theorem thenableOnce (rt : Runtime) (s : Loop) (i token receiver fn : Nat)
    (rs : List Reaction) (v : Outcome) (later : List Outcome) (h : Heap) (c : Completion)
    (wait : s.promises i = .assimilating token rs)
    (fresh : token ≠ s.nextTicket)
    (result : rt.callThen fn receiver token s.heap = (h,v :: later,c)) :
    invokeThen rt s i token receiver fn = deliver rt i token {s with heap := h} v := by
  let t := deliver rt i token {s with heap := h} v
  have done : ∀ w, deliver rt i token t w = t := tokenConsumed rt {s with heap := h} i token rs v wait fresh
  have ignore : later.foldl (deliver rt i token) t = t := by
    clear result
    induction later with
    | nil => rfl
    | cons x xs ih =>
      rw [List.foldl_cons,done x]
      exact ih
  unfold invokeThen
  rw [result]
  simp only [List.foldl_cons]
  generalize ht : deliver rt i token {s with heap := h} v = u at *
  change t = u at ht
  subst u
  rw [ignore]
  cases c <;> simp [done]

def react (rt : Runtime) (s : Loop) (r : Reaction) (v : Outcome) : Loop :=
  match handler r v with
  | (none,_) => settle s r.child v r.forward
  | (some f,x) =>
    let (h,c) := rt.call f x s.heap
    let t := {s with heap := h}
    match c with
    | .raised e => settle t r.child (.rejected e)
    | .normal y | .returned y =>
      resolveValue rt t r.child (.fulfilled y)
    | _ => settle t r.child (.rejected rt.typeError)

def run (rt : Runtime) (s : Loop) : Job → Loop
  | .thenable i token receiver fn => invokeThen rt s i token receiver fn
  | .resolve i v => resolveValue rt s i v
  | .reaction r v => react rt s r v
  | .adopt child source => register s source {child, forward := some source}
  | .timer i scope =>
    if s.timers i = some scope ∧ s.disposed = false then
      {s with timers := replace s.timers i none, fired := s.fired ++ [i]} else s
  | .flush => if s.flushing || s.disposed then s else {s with flushing := true}

def finishFlush (s : Loop) : Loop :=
  {s with flushing := false, micro := if Replay.retryFlush s.disposed s.work then s.micro ++ [.flush] else s.micro}

def tick (rt : Runtime) (s : Loop) : Loop :=
  match s.micro with
  | j::js => run rt {s with micro := js} j
  | [] =>
    match s.tasks with
    | j::js => run rt {s with tasks := js} j
    | [] => s

theorem rejectionPropagation (rt : Runtime) (s : Loop) (r : Reaction) (e : Value)
    (h : r.failure = none) :
    react rt s r (.rejected e) = settle s r.child (.rejected e) r.forward := by
  simp [react,handler,h]

theorem callbackThrows (rt : Runtime) (s : Loop) (r : Reaction) (v : Outcome)
    (f : Nat) (x e : Value) (h : Heap) (fn : handler r v = (some f,x))
    (raises : rt.call f x s.heap = (h,.raised e)) :
    react rt s r v = settle {s with heap := h} r.child (.rejected e) := by simp [react,fn,raises]

theorem jobPriority (rt : Runtime) (s : Loop) (j : Job) (js : List Job)
    (q : s.micro = j :: js) :
    tick rt s = run rt {s with micro := js} j := by simp [tick,q]

theorem cancelTimer (rt : Runtime) (s : Loop) (i scope : Nat) (gone : s.timers i = none) :
    run rt s (.timer i scope) = s := by simp [run,gone]

theorem flushGate (s : Loop) :
    (finishFlush s).flushing = false ∧
    (finishFlush s).micro = if s.disposed = false ∧ s.work then s.micro ++ [.flush] else s.micro := by
  simp [finishFlush,Replay.retryFlush]

theorem hostFence (active existsNow disposed : Bool) (a b : Nat) :
    (Replay.dropCompletion existsNow disposed = false ↔ existsNow ∧ disposed = false) ∧
    (Replay.timerOwner a b = true ↔ a = b) ∧
    (Replay.timerInactive active = false ↔ active) := by
  simp [Replay.dropCompletion,Replay.timerOwner,Replay.timerInactive]

-- Any finite interleaving can add callbacks, deliver host completions or
-- schedule a turn. Job execution is atomic at this abstraction boundary.
inductive Event where
  | thenDo (id : Nat) (r : Reaction)
  | complete (id : Nat) (v : Outcome)
  | link (id p : Nat)
  | callback (id ticket : Nat) (v : Outcome)
  | enqueue (job : Job)
  | cancel (id : Nat)
  | finish
  | turn

def stepJob (rt : Runtime) (s : Loop) : Event → Loop
  | .thenDo i r => register s i r
  | .complete i v => resolveValue rt s i v
  | .callback i ticket v => deliver rt i ticket s v
  | .link i p => follow s i p rt.typeError
  | .enqueue job => {s with tasks := s.tasks ++ [job]}
  | .cancel id => {s with timers := replace s.timers id none}
  | .finish => finishFlush s
  | .turn => tick rt s

def Stable (op : Loop → Loop) : Prop :=
  ∀ s i v, s.promises i = .done v → (op s).promises i = .done v

theorem stableSettle (j : Nat) (w : Outcome) (fromId : Option Nat) :
    Stable (fun s => settle s j w fromId) := by
  intro s i v h
  by_cases eq : i = j
  · subst j; simp [settle,h]
  · simp only [settle]; split <;> try split
    all_goals simp [replace,eq,h]

theorem stableRegister (j : Nat) (r : Reaction) : Stable (fun s => register s j r) := by
  intro s i v h
  by_cases eq : i = j
  · subst j; simp [register,h]
  · simp only [register]; split <;> simp [replace,eq,h]

theorem stableFollow (j p : Nat) (err : Value) : Stable (fun s => follow s j p err) := by
  intro s i v h
  by_cases eq : i = j
  · subst j; simp [follow,h]
  · simp only [follow]; split
    · split
      · exact stableSettle _ _ _ s i v h
      · simp [replace,eq,h]
    · exact h

theorem stableAssimilate (rt : Runtime) (j receiver : Nat) :
    Stable (fun s => assimilate rt s j receiver) := by
  intro s i v h
  by_cases eq : i = j
  · subst j; simp [assimilate,h]
  · simp only [assimilate]
    split
    · split
      all_goals try split
      all_goals first | apply stableSettle; exact h | simp [replace,eq,h]
    · exact h

theorem stableResolve (rt : Runtime) (j : Nat) (w : Outcome) :
    Stable (fun s => resolveValue rt s j w) := by
  intro s i v h
  simp only [resolveValue]
  split
  all_goals try split
  all_goals first
    | apply stableSettle; exact h
    | apply stableFollow; exact h
    | apply stableAssimilate; exact h

theorem stableDeliver (rt : Runtime) (j token : Nat) (w : Outcome) :
    Stable (fun s => deliver rt j token s w) := by
  intro s i v h
  by_cases eq : i = j
  · subst j; simp [deliver,h]
  · simp only [deliver]
    split
    · split
      · apply stableResolve; simp [replace,eq,h]
      · exact h
    · exact h

theorem stableInvokeThen (rt : Runtime) (j ticket receiver fn : Nat) :
    Stable (fun s => invokeThen rt s j ticket receiver fn) := by
  intro s i v h
  have keep (xs : List Outcome) (t : Loop) (a : t.promises i = .done v) :
      (xs.foldl (deliver rt j ticket) t).promises i = .done v := by
    induction xs generalizing t with
    | nil => exact a
    | cons x xs ih => exact ih _ (stableDeliver rt _ _ _ _ i v a)
  simp only [invokeThen]
  split
  · apply stableDeliver; apply keep; exact h
  · apply keep; exact h

theorem stableReaction (rt : Runtime) (r : Reaction) (w : Outcome) :
    Stable (fun s => react rt s r w) := by
  intro s i v h
  simp only [react]
  split
  · exact stableSettle _ _ _ s i v h
  · split
    all_goals first
      | apply stableSettle; exact h
      | apply stableResolve; exact h

theorem stableJob (rt : Runtime) (j : Job) : Stable (fun s => run rt s j) := by
  intro s i v h
  cases j with
  | thenable _ _ _ _ => exact stableInvokeThen _ _ _ _ _ s i v h
  | resolve _ _ => exact stableResolve _ _ _ s i v h
  | adopt _ _ => exact stableRegister _ _ s i v h
  | reaction _ _ => exact stableReaction _ _ _ s i v h
  | timer _ _ | flush => simp only [run]; split <;> exact h

theorem stableTurn (rt : Runtime) (ev : Event) : Stable (fun s => stepJob rt s ev) := by
  intro s i v h
  cases ev with
  | thenDo _ _ => exact stableRegister _ _ s i v h
  | complete _ _ => exact stableResolve _ _ _ s i v h
  | link _ _ => exact stableFollow _ _ _ s i v h
  | callback _ _ _ => exact stableDeliver rt _ _ _ s i v h
  | turn =>
    simp only [stepJob,tick]
    split
    · exact stableJob _ _ {s with micro := _} i v h
    · split
      · exact stableJob _ _ {s with tasks := _} i v h
      · exact h
  | _ => exact h

theorem irreversible (rt : Runtime) (s : Loop) (i : Nat) (v : Outcome) (xs : List Event)
    (h : s.promises i = .done v) :
    (xs.foldl (stepJob rt) s).promises i = .done v := by
  induction xs generalizing s with
  | nil => exact h
  | cons e es ih => exact ih _ (stableTurn rt e s i v h)
end Jobs

namespace Jobs
open JS

-- Independent agents have separate heaps and event loops. Arbitrary
-- interleaving is allowed. Shared memory is outside this transition system.
abbrev Agents := Nat → Loop
def schedule (rt : Runtime) (a : Agents) (e : Nat × Event) : Agents :=
  replace a e.1 (stepJob rt (a e.1) e.2)

theorem interleaving (rt : Runtime) (xs : List (Nat × Event)) (a : Agents) (i : Nat) :
    xs.foldl (schedule rt) a i =
      (xs.filterMap (fun e => if e.1 = i then some e.2 else none)).foldl (stepJob rt) (a i) := by
  induction xs generalizing a with
  | nil => rfl
  | cons e xs ih =>
    rw [List.foldl_cons,ih]
    by_cases eq : e.1 = i
    · simp [schedule,replace,eq]
    · simp [schedule,replace,eq,Ne.symm eq]

theorem concurrentSettlement (rt : Runtime) (xs : List (Nat × Event)) (a : Agents) (i p : Nat)
    (v : Outcome) (h : (a i).promises p = .done v) :
    (xs.foldl (schedule rt) a i).promises p = .done v := by
  rw [interleaving]
  exact irreversible _ _ _ _ _ h

theorem listenerOrder (s : Loop) (i : Nat) (rs : List Reaction)
    (v : Outcome) (h : s.promises i = .waiting []) :
    (settle (rs.foldl (fun a r => register a i r) s) i v).micro =
      s.micro ++ rs.map (fun r => .reaction r v) := by
  suffices ∀ (p : Loop) (before : List Reaction), p.promises i = .waiting before →
      (settle (rs.foldl (fun a r => register a i r) p) i v).micro =
      p.micro ++ (before ++ rs).map (fun r => .reaction r v) by
    simpa using this s [] h
  induction rs with
  | nil => intro p before hp; simp [settle,hp]
  | cons x xs ih =>
    intro p before hp
    have next : (register p i x).promises i = .waiting (before ++ [x]) := by
      simp [register,hp,replace]
    rw [List.foldl_cons,ih _ _ next]
    simp [register,hp]
end Jobs

namespace Jobs
open JS

-- Atomics on aligned shared Int32 cells. The list order is the chosen
-- sequentially consistent order. This excludes racy non-atomic accesses.
abbrev Words := Nat → UInt32
inductive Atomic where
  | load
  | store (v : UInt32)
  | add (v : UInt32)
  | cas (expected desired : UInt32)

def atomic (m : Words) (i : Nat) : Atomic → Words × UInt32
  | .load => (m, m i)
  | .store v => (replace m i v, v)
  | .add v => (replace m i (m i + v), m i)
  | .cas e v => (if m i = e then replace m i v else m, m i)

theorem casResult (m : Words) (i : Nat) (e v : UInt32) :
    (atomic m i (.cas e v)).2 = m i ∧
    (atomic m i (.cas e v)).1 i = if m i = e then v else m i := by
  by_cases h : m i = e <;> simp [atomic,h,replace]

theorem atomicIsolation (m : Words) (i j : Nat) (op : Atomic) (ne : j ≠ i) :
    (atomic m i op).1 j = m j := by
  cases op <;> simp [atomic,replace,ne]
  split <;> simp [replace,ne]

structure Machine where
  agents : Agents
  shared : Words
  replies : Nat → List UInt32

inductive Action where
  | job (e : Event)
  | memory (address : Nat) (op : Atomic)

def dispatch (rt : Runtime) (s : Machine) (e : Nat × Action) : Machine :=
  match e.2 with
  | .job ev => {s with agents := schedule rt s.agents (e.1,ev)}
  | .memory i op =>
    let (m,v) := atomic s.shared i op
    {s with shared := m, replies := replace s.replies e.1 (s.replies e.1 ++ [v])}

theorem sharedSettlement (rt : Runtime) (s : Machine) (xs : List (Nat × Action))
    (a i : Nat) (v : Outcome) (h : (s.agents a).promises i = .done v) :
    ((xs.foldl (dispatch rt) s).agents a).promises i = .done v := by
  induction xs generalizing s with
  | nil => exact h
  | cons e xs ih =>
    apply ih
    rcases e with ⟨j,ev⟩
    cases ev with
    | memory => exact h
    | job event =>
      by_cases eq : a = j
      · subst j; simpa [dispatch,schedule,replace] using stableTurn rt event (s.agents a) i v h
      · simp [dispatch,schedule,replace,eq,h]

-- A single 0 → 1 lock without release. Any number of agents may try it.
def acquire (i : Nat) (s : Words × List Nat) (agent : Nat) : Words × List Nat :=
  let (m,old) := atomic s.1 i (.cas 0 1)
  (m, if old = 0 then agent :: s.2 else s.2)

theorem lockHeld (i : Nat) (m : Words) (prior xs : List Nat) (held : m i ≠ 0) :
    xs.foldl (acquire i) (m,prior) = (m,prior) := by
  induction xs <;> simp_all [acquire,atomic]

theorem uniqueWinner (i a : Nat) (m : Words) (xs : List Nat) (free : m i = 0) :
    (a::xs).foldl (acquire i) (m,[]) = (replace m i 1,[a]) := by
  simp only [List.foldl_cons,acquire,atomic,free,if_true]
  apply lockHeld
  simp [replace]
end Jobs
