import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';

const tsc = join(dirname(createRequire(import.meta.url).resolve('typescript/package.json')), 'bin/tsc');
const outputs = new Map<string, string>();

/** Compile isolated test fixtures through the same TS7 binary as application builds. */
export function transpile(source: string): string {
  const cached = outputs.get(source);
  if (cached !== undefined) return cached;
  const cwd = mkdtempSync(join(tmpdir(), 'anseronui-emit-'));
  try {
    writeFileSync(join(cwd, 'input.ts'), source);
    execFileSync(process.execPath, [tsc, '--ignoreConfig', '--noCheck', '--noResolve',
      '--target', 'es2022', '--module', 'commonjs', 'input.ts'], { cwd });
    const output = readFileSync(join(cwd, 'input.js'), 'utf8');
    outputs.set(source, output);
    return output;
  } finally { rmSync(cwd, { recursive: true, force: true }); }
}
