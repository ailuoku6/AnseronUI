import vm from "node:vm";
import { emitSource } from "./ts7/emit.js";

/** Every invocation gets fresh globals and a bounded execution window. */
export function evaluateNodeComptime(source: string, timeoutMs: number): unknown {
  const js = emitSource("("+source+")()", "ts", { target: "esnext", module: "esnext" });
  // Shadow V8's per-context console, which otherwise produces no output.
  // The capture walk rejects direct console references before evaluation.
  return vm.runInNewContext(js, { console: undefined }, { timeout: timeoutMs });
}
