/*
 * Modified by AnseronUI contributors in 2026 for embedded library builds.
 * Distributed under Apache-2.0. See internal/toolchain/async-embedding.patch.
 */
// SDK nodes and the ScriptC adapter use different node representations.
import type * as sdk from "typescript/unstable/ast";
import type * as ts7 from "./adapter.js";

function assertWorldsAreDisjoint(
  sdkNode: sdk.Node,
  node7: ts7.Node,
  sdkFile: sdk.SourceFile,
  file7: ts7.SourceFile,
): void {
  // @ts-expect-error a SDK node must not flow into the 7 world
  const _a: ts7.Node = sdkNode;
  // @ts-expect-error a 7 node must not flow into the SDK world
  const _b: sdk.Node = node7;
  // @ts-expect-error a SDK source file must not flow into the 7 world
  const _c: ts7.SourceFile = sdkFile;
  // @ts-expect-error a 7 source file must not flow into the SDK world
  const _d: sdk.SourceFile = file7;
  void [_a, _b, _c, _d];
}
void assertWorldsAreDisjoint;
