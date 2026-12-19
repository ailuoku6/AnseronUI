import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

/** Isolated TS7 emit. Never resolve the caller's imports or tsconfig. */
export function emitSource(source: string, extension: "ts" | "tsx", options: Record<string, unknown>): string {
  const cwd = mkdtempSync(join(tmpdir(), "scriptc-emit-"));
  try {
    const file = "input." + extension;
    writeFileSync(join(cwd, file), source);
    writeFileSync(join(cwd, "tsconfig.json"), JSON.stringify({
      files: [file], compilerOptions: { ...options, noResolve: true, noCheck: true, types: [], moduleDetection: "legacy" },
    }));
    const tsc = join(dirname(createRequire(import.meta.url).resolve("typescript/package.json")), "bin/tsc");
    execFileSync(process.execPath, [tsc, "-p", "tsconfig.json"], { cwd });
    return readFileSync(join(cwd, "input.js"), "utf8");
  } finally { rmSync(cwd, { recursive: true, force: true }); }
}
