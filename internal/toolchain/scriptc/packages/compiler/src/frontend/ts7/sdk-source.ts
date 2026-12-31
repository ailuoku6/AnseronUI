/*
 * Modified by AnseronUI contributors in 2026 for embedded library builds.
 * Distributed under Apache-2.0. See internal/toolchain/async-embedding.patch.
 */
import { API } from "typescript/unstable/sync";
import { resolve } from "node:path";
import type { SourceFile } from "typescript/unstable/ast";

/** Detached SDK nodes for syntax-only consumers. Never open a user's project. */
export function parseSDKSource(name: string, text: string): { file: SourceFile; valid: boolean } {
  const path = resolve(name).replaceAll("\\", "/");
  const config = resolve("__scriptc_syntax.json").replaceAll("\\", "/");
  const files = new Map([[path, text], [config, JSON.stringify({
    files: [path], compilerOptions: { noLib: true, types: [], allowJs: true, noResolve: true, jsx: "preserve" },
  })]]);
  const api = new API({ fs: { readFile: f => files.get(f) ?? null, fileExists: f => files.has(f) } });
  try {
    const project = api.updateSnapshot({ openProjects: [config] }).getProject(config);
    if (!project) throw new Error("Cannot open TS7 syntax project");
    const file = project.program.getSourceFile(path);
    if (!file) throw new Error("Cannot parse " + path);
    return { file, valid: project.program.getSyntacticDiagnostics(path).length === 0 };
  } finally { api.close(); }
}
