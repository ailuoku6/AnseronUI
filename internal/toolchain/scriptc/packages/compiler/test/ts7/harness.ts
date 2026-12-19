import { createProgram } from "../../src/frontend/ts7/program-adapter.js";
import * as sdk from "typescript/unstable/ast";
import { API, type Project } from "typescript/unstable/sync";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ambientDtsPath, fallbackDtsPath } from "../../src/frontend/program.js";
import { fallbackModulesNamedIn } from "../../src/frontend/dts-paths.js";
import * as ad from "../../src/frontend/ts7/adapter.js";

export { ad, sdk };

export function options7(): ad.Ts7CompilerOptions {
  return {
    strict: true,
    target: ad.ScriptTarget.ESNext as number,
    module: ad.ModuleKind.ESNext as number,
    moduleResolution: ad.ModuleResolutionKind.Bundler as number,
    lib: ["lib.es2023.d.ts"],
    types: [],
    allowImportingTsExtensions: true,
    allowJs: true,
    checkJs: true,
    resolveJsonModule: true,
    noEmit: true,
  };
}

export interface TwoWorlds {
  dir: string;
  files: string[];
  sdk: Project;
  p7: ad.Ts7Program;
  c7: ad.CheckerFacade;
  dispose(): void;
}

/** Writes the fixture sources to a temp dir and builds both programs over
 * identical roots: the fixtures plus scriptc's shipped ambient core and the
 * node fallback declarations (the no-tsconfig program shape loadProgram
 * builds). */
export function buildTwoWorlds(sources: Record<string, string>, host?: ad.Ts7Host): TwoWorlds {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-ts7-"));
  const files: string[] = [];
  for (const [name, text] of Object.entries(sources)) {
    const path = join(dir, name);
    writeFileSync(path, text);
    files.push(path);
  }
  const modules = Object.values(sources).flatMap((text) => fallbackModulesNamedIn(text));
  const roots = [...files, ambientDtsPath(), fallbackDtsPath(), ...new Set(modules)];
  const config = join(dir, "tsconfig.json");
  writeFileSync(config, JSON.stringify({ files: roots, compilerOptions: {
    ...options7(), target: "esnext", module: "esnext", moduleResolution: "bundler", lib: ["es2023"],
  }}));
  const api = new API();
  const project = api.updateSnapshot({ openProjects: [config] }).getProject(config);
  if (!project) { api.close(); throw new Error("Missing SDK project"); }
  const p7 = createProgram(roots, options7(), host);
  return {
    dir,
    files,
    sdk: project,
    p7,
    c7: p7.getTypeChecker(),
    dispose() { p7.dispose(); api.close(); rmSync(dir, { recursive: true, force: true }); },
  };
}

/** Compare the SDK and ScriptC's independent RPC decoder in preorder. */
export function walkBoth(w: TwoWorlds, file: string) {
  const sdkFile = w.sdk.program.getSourceFile(file);
  const nativeFile = w.p7.getSourceFile(file);
  if (!sdkFile || !nativeFile) throw new Error("Missing fixture " + file);
  const nodes: sdk.Node[] = [];
  const native: ad.Node[] = [];
  function visit(n: sdk.Node) { nodes.push(n); n.forEachChild(visit); }
  function decode(n: ad.Node) { native.push(n); n.forEachChild(decode); }
  visit(sdkFile);
  decode(nativeFile);
  return { nodes, native };
}

export function kindName7(kind: number): string {
  return ((ad.SyntaxKind as Record<number, string | number>)[kind] as string) ?? String(kind);
}

const OPENERS: Record<string, string> = { "(": ")", "[": "]", "{": "}", "<": ">" };
const CLOSERS = new Set(Object.values(OPENERS));

/** Splits `s` on `sep` at bracket depth 0, honoring quotes and skipping the
 * ">" of "=>" arrows. */
function splitTopLevel(s: string, sep: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (ch === '"' || ch === "'" || ch === "`") {
      const quote = ch;
      i++;
      while (i < s.length && s[i] !== quote) i += s[i] === "\\" ? 2 : 1;
      continue;
    }
    if (ch === "=" && s[i + 1] === ">") {
      i++; // the arrow's ">" is not a closer
      continue;
    }
    if (ch in OPENERS) depth++;
    else if (CLOSERS.has(ch)) depth--;
    else if (depth === 0 && s.startsWith(sep, i)) {
      parts.push(s.slice(start, i));
      start = i + sep.length;
      i += sep.length - 1;
    }
  }
  parts.push(s.slice(start));
  return parts;
}

function canonLevel(s: string, insideBraces: boolean): string {
  // Canonicalize every bracketed region's interior first (recursively).
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (ch === '"' || ch === "'" || ch === "`") {
      const quote = ch;
      const from = i;
      i++;
      while (i < s.length && s[i] !== quote) i += s[i] === "\\" ? 2 : 1;
      out += s.slice(from, i + 1);
      continue;
    }
    if (ch === "=" && s[i + 1] === ">") {
      out += "=>";
      i++;
      continue;
    }
    if (ch in OPENERS) {
      // find the matching closer at this level
      let depth = 1;
      let j = i + 1;
      while (j < s.length && depth > 0) {
        const cj = s[j]!;
        if (cj === '"' || cj === "'" || cj === "`") {
          const q = cj;
          j++;
          while (j < s.length && s[j] !== q) j += s[j] === "\\" ? 2 : 1;
        } else if (cj === "=" && s[j + 1] === ">") {
          j++;
        } else if (cj in OPENERS) depth++;
        else if (CLOSERS.has(cj)) depth--;
        j++;
      }
      out += ch + canonLevel(s.slice(i + 1, j - 1), ch === "{") + s[j - 1];
      i = j - 1;
      continue;
    }
    out += ch;
  }
  // Object-type members are unordered: sort "; "-separated members.
  if (insideBraces) {
    out = splitTopLevel(out, ";")
      .map((m) => m.trim())
      .filter((m) => m !== "")
      .sort()
      .join("; ");
  }
  // Union and intersection arms are unordered. The textual wrinkle: a label
  // ("encoding: "), arrow ("() => "), or return-position prefix glues onto
  // the FIRST arm ("encoding: A | B" — the union is A | B, not
  // "encoding: A" | B), so before sorting, peel the first arm's prefix (its
  // last top-level ": " or "=> ") when no other arm carries one.
  out = sortArms(sortArms(out, " | "), " & ");
  return out;
}

function lastTopLevelPrefixEnd(s: string): number {
  let depth = 0;
  let last = -1;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (ch === '"' || ch === "'" || ch === "`") {
      const quote = ch;
      i++;
      while (i < s.length && s[i] !== quote) i += s[i] === "\\" ? 2 : 1;
      continue;
    }
    if (ch === "=" && s[i + 1] === ">") {
      if (depth === 0 && s[i + 2] === " ") last = i + 3;
      i++;
      continue;
    }
    if (ch in OPENERS) depth++;
    else if (CLOSERS.has(ch)) depth--;
    else if (depth === 0 && ch === ":" && s[i + 1] === " ") last = i + 2;
  }
  return last;
}

function sortArms(text: string, sep: string): string {
  const parts = splitTopLevel(text, sep).map((a) => a.trim());
  if (parts.length < 2) return text;
  let prefix = "";
  const cut = lastTopLevelPrefixEnd(parts[0]!);
  const othersUnprefixed = parts.slice(1).every((p) => lastTopLevelPrefixEnd(p) < 0);
  if (cut >= 0 && othersUnprefixed) {
    prefix = parts[0]!.slice(0, cut);
    parts[0] = parts[0]!.slice(cut);
  }
  return prefix + parts.sort().join(sep);
}

/** Order-insensitive canonical form of a typeToString rendering. */
export function canonTypeText(s: string): string {
  return canonLevel(s, false);
}
