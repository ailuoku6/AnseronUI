import Safety

-- Feed validated transport events. Chunks carry the first node ID of their payload.
def main : IO Unit := do
  let input ← IO.getStdin
  let mut state : State := {}
  let mut slots : Buffer := fun _ => none
  repeat
    let line ← input.getLine
    if line.isEmpty then break
    let parts := line.trimAscii.toString.splitOn " "
    let n := fun i => ((parts[i]?).getD "0").toNat?.getD 0
    let op := parts.headD ""
    if op == "chunk" then
      slots := putChunk slots (n 1) (n 2)
      IO.println "null"
    else if op == "end" then
      match assemble (n 1) slots with
      | some xs => IO.println (toString xs)
      | none => IO.println "null"
    else
      let e := match op with
        | "create" => Wire.create (n 1)
        | "release" => .packet (n 1) .release
        | "begin" => .packet (n 1) (.beginTx (n 2))
        | "ack" => .packet (n 1) (.ack (n 2))
        | "reset" => .packet (n 1) (.reset (n 2) (n 3))
        | "core" => .packet (n 1) (.coreAck (n 2))
        | "host" => .packet (n 1) (.hostAck (n 2))
        | _ => .packet 0 .release
      state := project state e
      IO.println state.published.length
