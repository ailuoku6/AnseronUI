// Compare ScriptC resolution with the TS7 CLI. The SDK has no standalone
// resolveModuleName, so batch imports by directory and read --traceResolution.
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import * as sdk from "typescript/unstable/ast";
import { openProject } from "../../../../scripts/typescript.mjs";
import { globSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, test } from "vitest";
import {
  clearResolveCaches,
  projectDtsRuntimeSibling,
  resolveBareModule,
  resolveProjectImport,
  resolveProjectModule,
  resolveRelativeModule,
  resolveTypeDirective,
  setProjectPathMappings,
} from "../../src/frontend/resolve.js";
import { packageShimFor } from "../../src/frontend/package-shims.js";
import { isRelativeSpecifier } from "../../src/frontend/workspace-registry.js";


const repoRoot = join(import.meta.dirname, "../../../..");


function belongsToProjectSweep(file: string): boolean {
  const portable = file.replaceAll("\\", "/");
  return !portable.includes("/node_modules/") && !portable.includes("/store/");
}

/** Every source file under tests/ that scriptc's preflight could scan —
 * node_modules excluded (preflight never collects edges inside packages;
 * npm.ts's runtime resolver owns that world and has its own suite). */
function sweepFiles(): string[] {
  const roots = [
    "tests/corpus",
    "tests/diagnostics",
    "tests/coverage-fixtures",
    "tests/fixtures",
    "tests/deadstrip",
  ];
  const files: string[] = [];
  for (const root of roots) {
    for (const ext of ["ts", "tsx", "js", "mjs", "cjs", "jsx"]) {
      files.push(...globSync(join(repoRoot, root, `**/*.${ext}`)).filter(belongsToProjectSweep));
    }
  }
  return files.sort();
}

test("the project sweep excludes package runtime trees on every path separator", () => {
  expect(belongsToProjectSweep("/repo/tests/fixtures/npm/node_modules/pkg/index.js")).toBe(false);
  expect(belongsToProjectSweep("D:\\repo\\tests\\fixtures\\npm\\node_modules\\pkg\\index.js")).toBe(
    false,
  );
  expect(belongsToProjectSweep("/repo/tests/fixtures/provenance/store/pkg/index.js")).toBe(false);
  expect(belongsToProjectSweep("D:\\repo\\tests\\fixtures\\provenance\\store\\pkg\\index.js")).toBe(
    false,
  );
  expect(belongsToProjectSweep("D:\\repo\\tests\\fixtures\\npm\\cases\\main.ts")).toBe(true);
});

/** All module specifiers of one file: import/export declarations, dynamic
 * import("lit"), require("lit") — the same shapes preflight edges. The walk
 * uses an EXPLICIT stack: the sweep sees the deep-nesting-preflight fixture
 * (a ~7000-term binary chain — TypeScript's parser trampolines it, but a
 * recursive forEachChild visit would overflow exactly like the compiler
 * walks this fixture exists to pin). */
const tsc = join(dirname(createRequire(import.meta.url).resolve("typescript/package.json")), "bin/tsc");
type Resolution = {
  resolvedFileName: string;
  isExternalLibraryImport: boolean;
  packageId?: {name: string; version: string};
};
const portable = (file: string) => file.replaceAll("\\", "/");

function traceImports(inputs: Map<string,string[]>, paths?: Record<string,string[]>) {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-reference-"));
  const probes = new Map<string,string>();
  const resolutions = new Map<string,Resolution>();
  try {
    let id = 0;
    for (const [file, specs] of inputs) {
      if (!specs.length) continue;
      const probe = join(dirname(file), "__scriptc_resolve_" + process.pid + "_" + (++id) + ".ts");
      writeFileSync(probe, specs.map(spec => "import " + JSON.stringify(spec) + ";").join("\n"), { flag: "wx" });
      probes.set(portable(probe), file);
    }
    const config = join(dir, "tsconfig.json");
    writeFileSync(config, JSON.stringify({files:[...probes.keys()], compilerOptions: {
      allowJs:true, noEmit:true, noCheck:true, types:[], target:"esnext", module:"esnext",
      moduleResolution:"bundler", resolveJsonModule:true, traceResolution:true, paths,
    }}));
    const result = spawnSync(process.execPath, [tsc, "-p", config], {encoding:"utf8",maxBuffer:128*1024*1024});
    if (result.error) throw result.error;
    if (result.signal || result.status === 1 && !result.stdout.includes("======== Resolving module"))
      throw new Error(result.stderr + result.stdout.slice(-800));
    const active = new Map<string,string>();
    const observed = new Set<string>();
    for (const line of result.stdout.split(/\r?\n/)) {
      const from = /^======== Resolving module '(.+)' from '(.+)'\. ========/.exec(line);
      if (from) { active.set(from[1]!, from[2]!); continue; }
      const match = /^======== Module name '(.+?)' was (?:successfully resolved to '(.+?)'(?: with Package ID '(.+?)')?|not resolved)\. ========/.exec(line);
      if (!match) continue;
      const [,spec,path,pkg] = match;
      const file = probes.get(active.get(spec!) ?? "");
      if (!file) continue;
      const key = file + "\0" + spec;
      observed.add(key);
      if (path) {
        // A package ID may append peer dependencies after the first +.
        const id = pkg?.split("+")[0]?.match(/^((?:@[^/]+\/)?[^/@]+).*@([^@]+)$/);
        resolutions.set(key, {resolvedFileName:path, isExternalLibraryImport:path.includes("/node_modules/") || (!!pkg && !spec!.startsWith("#") && !isRelativeSpecifier(spec!)),
          packageId:id ? { name:id[1]!, version:id[2]! } : undefined});
      }
      active.delete(spec!);
    }
    return (file:string,spec:string) => {
      const key = file + "\0" + spec;
      if (!observed.has(key)) throw new Error("Missing TS7 trace for " + file + " " + spec);
      return resolutions.get(key) ?? null;
    };
  } finally {
    for (const probe of probes.keys()) rmSync(probe, {force:true});
    rmSync(dir,{recursive:true,force:true});
  }
}

function specifiersOf(sf: sdk.SourceFile): string[] {
  const out = new Set<string>();
  const stack: sdk.Node[] = [sf];
  const children: sdk.Node[] = [];
  while (stack.length > 0) {
    const n = stack.pop()!;
    if (
      (sdk.isImportDeclaration(n) || sdk.isExportDeclaration(n)) &&
      n.moduleSpecifier !== undefined &&
      sdk.isStringLiteral(n.moduleSpecifier)
    ) {
      out.add(n.moduleSpecifier.text);
    } else if (sdk.isCallExpression(n)) {
      const arg = n.arguments[0];
      const isImport = n.expression.kind === sdk.SyntaxKind.ImportKeyword;
      const isRequire =
        sdk.isIdentifier(n.expression) &&
        n.expression.text === "require" &&
        n.arguments.length === 1;
      if ((isImport || isRequire) && arg !== undefined && sdk.isStringLiteralLikeNode(arg)) {
        out.add(arg.text);
      }
    }
    children.length = 0;
    n.forEachChild( (c) => {
      children.push(c);
    });
    for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]!);
  }
  return [...out];
}

test("relative and bare specifiers across the whole test tree resolve identically", () => {
  clearResolveCaches();
  const files = sweepFiles();
  expect(files.length).toBeGreaterThan(500);
  let relative = 0;
  let bare = 0;
  const failures: string[] = [];
  const session = openProject(files, { noLib:true, allowJs:true, noResolve:true, jsx:"preserve" });
  const inputs = new Map<string,string[]>();
  try {
    for (const file of files) inputs.set(file, specifiersOf(session.program.getSourceFile(file)!));
  } finally { session.close(); }
  const lookup = traceImports(inputs);
  for (const [file,specs] of inputs) {
    for (const spec of specs) {
      const reference = lookup(file, spec);
      // Bare '.' and '..' are the relative directory forms (SEMANTICS 362)
      // — TS7 resolves them relative too, so they ride the relative arm.
      if (isRelativeSpecifier(spec)) {
        relative++;
        const ours = resolveRelativeModule(file, spec);
        // The ONE deliberate relative-resolution delta: a PROJECT
        // declaration twin answers its runtime sibling (Node loads the
        // JS; resolve.ts's projectDtsRuntimeSibling) where TypeScript answers
        // the .d.ts — parity holds over the sibling-mapped answer.
        const theirsRaw = reference?.resolvedFileName ?? null;
        const theirs =
          theirsRaw !== null ? (projectDtsRuntimeSibling(theirsRaw) ?? theirsRaw) : null;
        if (ours !== theirs) {
          failures.push(`${file} '${spec}': ours=${ours} TS7=${theirs}`);
        }
        continue;
      }
      if (spec.startsWith("node:")) continue; // never a resolver question
      // A package scriptc implements itself (package-shims.ts) resolves
      // to its built-in module by design; TypeScript answers the installed
      // package.
      if (packageShimFor(file, spec) !== null) continue;
      bare++;
      // PROJECT imports (#alias / self-name): TS7's NON-external answers
      // for bare specifiers are exactly the package.json-mediated
      // resolutions inside the project — resolveProjectImport must agree.
      // A package scriptc implements itself (package-shims.ts) answers its
      // shim module where TypeScript answers the installed package, so only the
      // external-library answer below is compared for it.
      const oursProj = resolveProjectImport(file, spec);
      const theirsProj =
        reference && !reference.isExternalLibraryImport ? reference.resolvedFileName : null;
      if (oursProj !== theirsProj && packageShimFor(file, spec) === null) {
        failures.push(`${file} '${spec}' (project): ours=${oursProj} TS7=${theirsProj}`);
      }
      const ours = resolveBareModule(file, spec);
      const theirs = reference && reference.isExternalLibraryImport ? reference : null;
      const oursFile = ours?.typesFile ?? null;
      const theirsFile = theirs?.resolvedFileName ?? null;
      if (oursFile !== theirsFile) {
        failures.push(`${file} '${spec}': ours=${oursFile} TS7=${theirsFile}`);
        continue;
      }
      if (theirs !== null && ours !== null) {
        const theirName = theirs.packageId?.name;
        if (theirName !== undefined && ours.packageName !== theirName) {
          failures.push(`${file} '${spec}': packageName ours=${ours.packageName} TS7=${theirName}`);
        }
        if (ours.version !== theirs.packageId?.version) {
          failures.push(
            `${file} '${spec}': version ours=${ours.version} TS7=${theirs.packageId?.version}`,
          );
        }
      }
    }
  }
  expect(failures, failures.slice(0, 20).join("\n")).toEqual([]);
  expect(relative).toBeGreaterThan(50);
  expect(bare).toBeGreaterThan(20);
});

test("synthetic edge shapes: extension substitution, directories, exports maps, @types", () => {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-resolve-parity-"));
  const write = (rel: string, text = "export const x = 1;\n"): void => {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), text);
  };
  // Relative shapes: every substitution family, shadowing pairs, JSON,
  // directories with and without package.json fields.
  write("src/from.ts");
  write("src/a.ts");
  write("src/b.js");
  write("src/both.ts");
  write("src/both.js");
  write("src/decl.d.ts");
  write("src/m.mts");
  write("src/mj.mjs");
  write("src/c.cts");
  write("src/cj.cjs");
  write("src/data.json", '{"k":1}\n');
  write("src/typedjson.d.json.ts");
  write("src/typedjson.json", "{}\n");
  write("src/dir/index.ts");
  write("src/jsdir/index.js");
  write("src/pkgdir/package.json", JSON.stringify({ main: "./lib/entry.js" }));
  write("src/pkgdir/lib/entry.js");
  write("src/pkgdir/lib/entry.ts");
  write("src/typesdir/package.json", JSON.stringify({ types: "./t.d.ts", main: "./m.js" }));
  write("src/typesdir/t.d.ts");
  write("src/typesdir/m.js");
  // node_modules shapes: main-substitution, exports conditions, subpaths,
  // patterns, @types fallback (plain and scoped), versionless packages.
  const nm = "src/node_modules";
  write(
    `${nm}/plain/package.json`,
    JSON.stringify({ name: "plain", version: "1.2.3", main: "index.js" }),
  );
  write(`${nm}/plain/index.d.ts`);
  write(`${nm}/plain/index.js`);
  write(`${nm}/plain/sub.d.ts`);
  write(
    `${nm}/exportsy/package.json`,
    JSON.stringify({
      name: "exportsy",
      version: "2.0.0",
      exports: {
        ".": { types: "./dist/root.d.ts", import: "./dist/root.mjs", require: "./dist/root.cjs" },
        "./deep/*": { types: "./dist/deep/*.d.ts" },
        "./onlyjs": "./dist/onlyjs.js",
      },
    }),
  );
  write(`${nm}/exportsy/dist/root.d.ts`);
  write(`${nm}/exportsy/dist/deep/thing.d.ts`);
  write(`${nm}/exportsy/dist/onlyjs.js`);
  write(`${nm}/exportsy/dist/onlyjs.d.ts`);
  write(
    `${nm}/untyped/package.json`,
    JSON.stringify({ name: "untyped", version: "0.1.0", main: "index.js" }),
  );
  write(`${nm}/untyped/index.js`);
  write(
    `${nm}/@types/untyped/package.json`,
    JSON.stringify({ name: "@types/untyped", version: "0.1.9", types: "index.d.ts" }),
  );
  write(`${nm}/@types/untyped/index.d.ts`);
  write(
    `${nm}/@scoped/thing/package.json`,
    JSON.stringify({ name: "@scoped/thing", version: "3.0.0", main: "./x.js" }),
  );
  write(`${nm}/@scoped/thing/x.js`);
  write(
    `${nm}/@types/scoped__thing/package.json`,
    JSON.stringify({ name: "@types/scoped__thing", version: "3.0.1", types: "main.d.ts" }),
  );
  write(`${nm}/@types/scoped__thing/main.d.ts`);
  write(`${nm}/noversion/package.json`, JSON.stringify({ name: "noversion", types: "index.d.ts" }));
  write(`${nm}/noversion/index.d.ts`);
  // Nested package.json subpaths (the @restart/hooks/useMergedRefs shape):
  // a subdirectory redirecting through its OWN package.json's types/main.
  write(
    `${nm}/nested/package.json`,
    JSON.stringify({ name: "nested", version: "1.0.0", main: "index.js" }),
  );
  write(`${nm}/nested/index.d.ts`);
  write(`${nm}/nested/index.js`);
  write(
    `${nm}/nested/sub/package.json`,
    JSON.stringify({ main: "../lib/s.js", module: "../esm/s.js", types: "../esm/s.d.ts" }),
  );
  write(`${nm}/nested/lib/s.js`);
  write(`${nm}/nested/esm/s.d.ts`);
  write(`${nm}/nested/esm/s.js`);
  write(`${nm}/nested/jsub/package.json`, JSON.stringify({ main: "../lib/j.js" }));
  write(`${nm}/nested/lib/j.js`);

  const from = join(dir, "src/from.ts");
  const specs = [
    "./a",
    "./a.js",
    "./a.ts",
    "./b",
    "./b.js",
    "./both",
    "./both.js",
    "./both.ts",
    "./decl",
    "./decl.js",
    "./m",
    "./m.mjs",
    "./mj.mjs",
    "./mj",
    "./c.cjs",
    "./cj.cjs",
    "./cj",
    "./data.json",
    "./typedjson.json",
    "./dir",
    "./jsdir",
    "./pkgdir",
    "./typesdir",
    "./missing",
    "./missing.js",
    "./missing.json",
    "./a.jsx",
    "./a.tsx",
    "plain",
    "plain/sub",
    "plain/sub.js",
    "plain/missing",
    "exportsy",
    "exportsy/deep/thing",
    "exportsy/onlyjs",
    "exportsy/nope",
    "untyped",
    "@scoped/thing",
    "@scoped/thing/x",
    "noversion",
    "ghost-package",
    "nested/sub",
    "nested/jsub",
    "nested/none",
  ];
  const failures: string[] = [];
  clearResolveCaches();
  const lookup = traceImports(new Map([[from, specs]]));
  for (const spec of specs) {
    const reference = lookup(from, spec);
    if (spec.startsWith("./")) {
      const ours = resolveRelativeModule(from, spec);
      const theirs = reference?.resolvedFileName ?? null;
      if (ours !== theirs) failures.push(`'${spec}': ours=${ours} TS7=${theirs}`);
      continue;
    }
    const ours = resolveBareModule(from, spec);
    const theirs = reference && reference.isExternalLibraryImport ? reference : null;
    if ((ours?.typesFile ?? null) !== (theirs?.resolvedFileName ?? null)) {
      failures.push(
        `'${spec}': ours=${ours?.typesFile ?? null} TS7=${theirs?.resolvedFileName ?? null}`,
      );
      continue;
    }
    if (ours && theirs) {
      const wantName =
        theirs.packageId?.name ??
        (spec.startsWith("@") ? spec.split("/").slice(0, 2).join("/") : spec.split("/")[0]!);
      if (ours.packageName !== wantName)
        failures.push(`'${spec}': packageName ours=${ours.packageName} TS7=${wantName}`);
      if (ours.version !== theirs.packageId?.version)
        failures.push(`'${spec}': version ours=${ours.version} TS7=${theirs.packageId?.version}`);
    }
  }
  rmSync(dir, { recursive: true, force: true });
  clearResolveCaches();
  expect(failures, failures.join("\n")).toEqual([]);
});

test("synthetic project imports: the imports field and self-name exports", () => {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-resolve-projimp-"));
  const write = (rel: string, text = "export const x = 1;\n"): void => {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), text);
  };
  write(
    "package.json",
    JSON.stringify({
      name: "pkg",
      type: "module",
      imports: {
        "#cjs": "./index.cjs",
        "#mjs": "./index.mjs",
        "#type": "./index.js",
        "#direct": "./direct.ts",
        "#wild/*": "./src/*",
        "#cond": { types: "./cond.d.ts", default: "./cond.js" },
        "#dead": "./nowhere.js",
      },
      exports: {
        ".": "./index.js",
        "./cjs": "./index.cjs",
        "./sub/*": "./src/*",
        "./srcmap/*.ts": { source: "./*.ts", default: "./*.js" },
      },
    }),
  );
  write("index.ts");
  write("index.cts");
  write("index.mts");
  write("direct.ts");
  write("src/foo.ts");
  write("cond.d.ts", "export declare const x: number;\n");
  write("cond.js");
  write("foo.ts");
  write("deep/inner.ts");
  const froms = [join(dir, "index.ts"), join(dir, "deep/inner.ts")];
  const specs = [
    // imports field: exact keys with extension substitution, direct .ts
    // targets, wildcards, condition objects, dead targets, and the Node
    // validity rule ("#" and "#/" never resolve).
    "#cjs",
    "#mjs",
    "#type",
    "#direct",
    "#wild/foo.js",
    "#wild/foo.ts",
    "#cond",
    "#dead",
    "#missing",
    "#",
    "#/foo.js",
    // self-name through exports: root, subpaths, wildcards, misses, and a
    // name that is NOT the package's ("other" walks node_modules instead).
    "pkg",
    "pkg/cjs",
    "pkg/sub/foo.js",
    "pkg/srcmap/foo.ts",
    "pkg/nope",
    "other",
  ];
  const failures: string[] = [];
  clearResolveCaches();
  const lookup = traceImports(new Map(froms.map(from => [from, specs])));
  for (const from of froms) {
    for (const spec of specs) {
      const reference = lookup(from, spec);
      const theirs =
        reference && !reference.isExternalLibraryImport ? reference.resolvedFileName : null;
      const ours = resolveProjectImport(from, spec);
      if (ours !== theirs) failures.push(`${from} '${spec}': ours=${ours} TS7=${theirs}`);
    }
  }
  rmSync(dir, { recursive: true, force: true });
  clearResolveCaches();
  expect(failures, failures.join("\n")).toEqual([]);
});

test("synthetic project paths use TypeScript's exact and best-pattern resolution", () => {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-resolve-paths-"));
  const write = (rel: string, text = "export const x = 1;\n"): void => {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), text);
  };
  write("main.ts");
  write("src/exact.ts");
  write("src/general/value.ts");
  write("src/special/value.ts");
  const configured = {
    exact: ["src/exact.ts"],
    "@app/*": ["missing/*", "src/general/*"],
    "@app/special/*": ["src/special/*"],
  };
  setProjectPathMappings(
    Object.fromEntries(
      Object.entries(configured).map(([key, targets]) => [
        key,
        targets.map((target) => join(dir, target)),
      ]),
    ),
  );
  const from = join(dir, "main.ts");
  expect(resolveProjectModule(from, join(dir, "src/exact.ts"))).toBe(
    join(dir, "src/exact.ts").replaceAll("\\", "/"),
  );
  const specs = ["exact", "@app/value", "@app/special/value", "@app/missing"];
  const lookup = traceImports(new Map([[from, specs]]), Object.fromEntries(
    Object.entries(configured).map(([name, targets]) => [name, targets.map(target => join(dir, target))])));
  for (const spec of specs) {
    const reference = lookup(from, spec);
    expect(resolveProjectImport(from, spec), spec).toBe(reference?.resolvedFileName ?? null);
  }
  clearResolveCaches();
  rmSync(dir, { recursive: true, force: true });
});

test("the 'node' type directive resolves identically from every fixture anchor", () => {
  const anchors = [
    join(repoRoot, "tests/fixtures/node-types/argv-env.ts"),
    join(repoRoot, "tests/corpus/001-hello.ts"),
    join(repoRoot, "packages/compiler/src/index.ts"),
    "/tmp/scriptc-nowhere/entry.ts",
  ];
  for (const anchor of anchors) {
    const file = join(dirname(anchor), "__type_reference.ts");
    const session = openProject([file], { noLib:true, types:["node"] }, { [file]:"export {};" });
    let theirs;
    try {
      theirs = session.program.getSourceFileNames().find((name:string) =>
        name.endsWith("/@types/node/index.d.ts")) ?? null;
    } finally { session.close(); }
    const ours = resolveTypeDirective("node", anchor);
    expect(ours, anchor).toBe(theirs);
  }
});
