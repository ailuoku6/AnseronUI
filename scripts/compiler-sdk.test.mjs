import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { API } from 'typescript/unstable/sync';
import { parse } from 'yaml';

const root = fileURLToPath(new URL('../internal/toolchain/scriptc/', import.meta.url));
const vendor = JSON.parse(readFileSync(new URL('../internal/toolchain/scriptc.vendor.json', import.meta.url), 'utf8'));
const files = new Set(vendor.sdkFiles);
const posix = path => path.split(sep).join('/');

test('compiler SDK explicitly includes Node types', () => {
  const config = JSON.parse(readFileSync(join(root, 'packages/compiler/tsconfig.json'), 'utf8'));
  assert.deepEqual(config.compilerOptions.types, ['node']);
});

test('compiler SDK includes existing relative import targets', () => {
  const missing = [];
  const config = join(root, 'sdk-files.json');
  const roots = [...files].filter(path => path.startsWith('packages/compiler/') && path.endsWith('.ts'));
  const api = new API({ fs: { readFile: path => path === config ? JSON.stringify({
    files: roots, compilerOptions: { noLib: true, noResolve: true, types: [] }
  }) : undefined } });
  try {
    const program = api.updateSnapshot({ openProjects: [config] }).getProject(config).program;
    for (const path of roots) {
      const file = program.getSourceFile(join(root, path));
      assert.ok(file, path);
      for (const { text: specifier } of file.imports ?? []) {
        if (!specifier.startsWith('.')) continue;
        const target = resolve(root, dirname(path), specifier);
        const stem = target.replace(/\.js$/, '');
        const candidates = [...new Set([target.endsWith('.ts') || target.endsWith('.json') ? target : `${stem}.ts`, join(stem, 'index.ts'), `${stem}.json`])];
        for (const candidate of candidates) {
          const local = posix(relative(root, candidate));
          if (local === '..' || local.startsWith('../') || !existsSync(candidate)) continue;
          if (!files.has(local)) missing.push(`${path}: ${specifier} -> ${local}`);
        }
      }
    }
  } finally { api.close(); }
  assert.deepEqual(missing, [], `Relative imports missing from compiler SDK:\n${missing.join('\n')}`);
});

test('compiler SDK includes native backend modules without their tests', () => {
  assert.ok(files.has('packages/compiler/src/backend/native/process.ts'));
  assert.ok(![...files].some(path => /^packages\/compiler\/src\/backend\/native\/.*\.test\.ts$/.test(path)));
});

test('scriptc compiler, CLI and runtime packs match the vendor release', () => {
  const repo = resolve(root, '../../..');
  const manifest = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8'));
  assert.equal(manifest.dependencies.scriptc, vendor.version);
  for (const pack of ['runtime-darwin-arm64', 'runtime-wasm32-wasi']) {
    assert.equal(manifest.optionalDependencies[`@scriptc/${pack}`], vendor.version);
  }
  for (const name of ['compiler', 'runtime', 'cli']) {
    assert.equal(JSON.parse(readFileSync(join(root, 'packages', name, 'package.json'), 'utf8')).version, vendor.version);
  }
});

test('framework, TSX and SDK compiler use the same TypeScript 7 in production', () => {
  const repo = resolve(root, '../../..');
  const read = dir => JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  const version = read(repo).dependencies.typescript;
  assert.match(version, /^7\./);
  for (const dir of [repo, join(repo, 'packages/ui-compiler'), join(root, 'packages/compiler')]) {
    assert.equal(read(dir).dependencies.typescript, version, dir);
  }
  for (const lock of ['pnpm-lock.yaml', 'docs/pnpm-lock.yaml']) {
    const { importers, packages } = parse(readFileSync(join(root, lock), 'utf8'));
    for (const name of Object.keys(packages)) {
      if (name.startsWith('typescript@')) assert.match(name, /^typescript@(7\.|5\.9\.3$)/, name);
    }
    for (const [workspace, importer] of Object.entries(importers)) {
      for (const kind of ['dependencies', 'optionalDependencies', 'devDependencies']) {
        for (const [name, dep] of Object.entries(importer[kind] ?? {})) {
          if (name === 'typescript') {
            if (kind === 'devDependencies') assert.match(dep.version, /^7\./, workspace);
            else assert.equal(dep.version, version, workspace);
          } else if (dep.specifier.startsWith('npm:typescript@')) {
            // The upstream tests compare parsers and TS server protocols.
            assert.equal(kind, 'devDependencies', workspace);
            assert(['typescript5', 'typescript-7.1'].includes(name), workspace);
          }
        }
      }
    }
  }
  for (const path of files) {
    if (path.startsWith('packages/compiler/src/') && path.endsWith('.ts')) {
      assert.doesNotMatch(readFileSync(join(root, path), 'utf8'), /['"]typescript(?:5|-7\.1)(?:['"]|\/)/, path);
    }
  }
});
