import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { API } from 'typescript/unstable/sync';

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

test('the framework, TSX compiler and bundled toolchain use a single TypeScript major', () => {
  const repo = resolve(root, '../../..');
  for (const dir of [repo, join(repo, 'packages/ui-compiler'), root, join(root, 'packages/compiler'), join(root, 'docs')]) {
    const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    const dependencies = { ...manifest.dependencies, ...manifest.devDependencies };
    assert.match(dependencies.typescript, /^7\./, dir);
    for (const specifier of Object.values(dependencies)) {
      if (specifier.startsWith('npm:typescript@')) assert.match(specifier, /^npm:typescript@7\./, dir);
    }
  }
  for (const lock of ['pnpm-lock.yaml', 'docs/pnpm-lock.yaml']) {
    const packages = readFileSync(join(root, lock), 'utf8').matchAll(/^  typescript@(\d+)\./gm);
    assert.deepEqual([...new Set(Array.from(packages, match => match[1]))], ['7'], lock);
  }
});
