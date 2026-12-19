import { readFileSync, writeFileSync, mkdirSync, mkdtempSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
const core = 'core/src/business-runtime.ts',
  protocol = 'protocol/src/index.ts';
const variants = [
  ['hooks', 'ui-compiler/src/index.ts', 'else if (early)', 'else if (!early && false)'],
  ['input', core, 'event.inputRevision <=', 'false && event.inputRevision <='],
  ['unset', protocol, 'delete next[key]', 'void next[key]'],
  [
    'effect',
    core,
    'const cleanup = withTimerScope(surface.timerScope, hook.setup);',
    'withTimerScope(surface.timerScope, hook.setup); const cleanup = withTimerScope(surface.timerScope, hook.setup);',
  ],
  ['ack', core, 'draft.finalizing || revision !== draft.revision', 'draft.finalizing'],
  ['generation', core, 'input.surfaceGeneration <=', 'input.surfaceGeneration <'],
  ['chunk', protocol, 'this.chunks.size !== begin.chunkCount || this.count !== begin.commandCount', 'false'],
  ['offset', 'ui/src/virtual-layout.ts', 'return sum;', 'return sum + 1;'],
  [
    'cancel',
    core,
    'if (request.owner === slot) {\n          surface.modules.delete',
    'if (false) {\n          surface.modules.delete',
  ],
  ...(process.argv.includes('--full')
    ? [
        ['lookup', 'ui/src/virtual-layout.ts', 'sum + this.sums[next] <=', 'sum + this.sums[next] >'],
        ['guard', 'ui-compiler/src/index.ts', 'else if (guarded)', 'else if (false)'],
      ]
    : []),
];
const out = resolve('.verification/tests/unit/mutation');
mkdirSync(out, { recursive: true });
const directory = mkdtempSync(out + '/run-');
function run([name, file, from, to]) {
  const output = directory + '/' + name + '.json';
  const tests = ['packages/core/test/agent-oracle.test.tsx', 'packages/ui-compiler/test/lower.test.ts'];
  const result = spawnSync(
    process.execPath,
    [
      'node_modules/vitest/vitest.mjs',
      'run',
      '--config',
      'scripts/testing/mutation.config.mjs',
      ...tests,
      '--reporter=json',
      '--outputFile=' + output,
    ],
    {
      encoding: 'utf8',
      timeout: 60000,
      env: {
        ...process.env,
        MUTATION_DIR: directory + '/' + name,
        ANSERON_MUTATION: JSON.stringify({ file, from, to }),
      },
    },
  );
  if (result.error?.code === 'ETIMEDOUT') return 'timeout';
  let report;
  try {
    report = JSON.parse(readFileSync(output, 'utf8'));
  } catch {
    return 'invalid';
  }
  if (result.status === 0 && report.numPassedTests > 0) return 'survived';
  return report.testResults.some((s) =>
    s.assertionResults.some(
      (a) =>
        a.status === 'failed' && a.failureMessages.some((m) => /AssertionError|expected|Error: \{"seed"/i.test(m)),
    ),
  )
    ? 'detected'
    : 'invalid';
}
if (run(['baseline']) !== 'survived') throw Error('Mutation baseline failed in ' + directory);
const results = variants.map((v) => ({ id: v[0], status: run(v) }));
const changes = spawnSync(
  'git',
  [
    'diff',
    'HEAD',
    '--',
    'scripts/performance-budgets.json',
    'scripts/agent/contracts.mjs',
    'packages/*/test',
    'scripts/testing/suites.mjs',
  ],
  { encoding: 'utf8' },
);
const review = changes.stdout
  .split('\n')
  .filter((x) => x.startsWith('diff --git') || /^[-+].*(skip|expect|budget|contract|assert)/i.test(x));
writeFileSync(out + '/report.json', JSON.stringify({ results, review }, null, 2));
console.table(results);
if (results.some((r) => r.status !== 'detected')) process.exitCode = 1;
