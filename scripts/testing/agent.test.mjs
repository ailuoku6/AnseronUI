import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import { contracts } from '../agent/contracts.mjs';
import { matrix, platforms, evidence, source } from './contracts.mjs';
import * as ts from 'typescript/unstable/ast';
import { parseSource } from '../agent/syntax.mjs';
const cli = (...args) => {
  const run = spawnSync(process.execPath, ['scripts/anseronui.mjs', ...args, '--json'], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  return JSON.parse(run.stdout);
};
test('API catalogue covers component exports and registered contract IDs are unique', () => {
  const { exports, components } = cli('describe');
  const { file: f } = parseSource('ui.ts', readFileSync('packages/ui/src/index.ts', 'utf8'));
  for (const s of f.statements)
    if (
      ts.isFunctionDeclaration(s) &&
      s.name &&
      /^[A-Z]/.test(s.name.text) &&
      s.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
    )
      assert(components.includes(s.name.text) && exports.includes(s.name.text), s.name.text);
  assert.equal(new Set(Object.values(contracts).map((c) => c.id)).size, components.length);
  const methods = cli('describe', 'NativeServices').properties.flatMap((p) => p.members ?? [p]);
  assert(methods.length >= 60);
  assert(cli('describe', 'TextInput').properties.some((p) => p.name === 'value' && p.required));
});
test('empty or stale evidence can never confirm a platform', () => {
  const cases = matrix(
    { web: { suite: 'web', contracts: { version: 'old', cases: [] }, status: 'passed' } },
    'new',
  );
  assert.equal(cases.length, platforms.length * Object.keys(contracts).length);
  assert(cases.every((c) => c.status === 'not-run'));
});
test('check resolves a single page and loads the example without a device', () => {
  const checked = cli('check', '--page', 'counter');
  assert.deepEqual(checked.files, ['examples/counter/page.tsx']);
  assert(cli('simulate', '--page', 'counter').results[0].nodes.some((n) => n.props.text === 'Count: 0'));
});

test('contracts require distinct current evidence and a successful suite', () => {
  mkdirSync('.verification', { recursive: true });
  const dir = mkdtempSync('.verification/agent-test-');
  const log = dir + '/partial.log';
  writeFileSync(
    log,
    'AnseronUIContract:view.resize\nAnseronUIContract:text.update\nAnseronUIContract:text.update\n',
  );
  const report = { suite: 'web', contractSource: source('web'), status: 'passed', steps: [{ log }] };
  report.contracts = evidence(report);
  const passed = () =>
    matrix({ web: report }, report.contractSource)
      .filter((c) => c.status === 'passed')
      .map((c) => c.id);
  assert.deepEqual(passed(), ['view.resize']);
  report.status = 'failed';
  assert.deepEqual(passed(), []);
});
test('simulation pauses the virtual clock while hidden and remounts in a new generation', () => {
  const [flow] = cli('verify', '--page', 'timers').results;
  assert.equal(flow.trace.at(-1).now, 2520);
  assert.equal(flow.nodes.find((n) => n.props.testID === 'timer-count').props.text, '计时次数: 1');
});

test('full check flags an aliased Hook after an early return in a dependency and config-only remains compatible', () => {
  mkdirSync('.verification', { recursive: true });
  const root = mkdtempSync('.verification/agent-check-');
  const config = root + '/anseronui.config.json';
  writeFileSync(
    config,
    JSON.stringify({
      schemaVersion: 2,
      buildId: 'demo',
      sourceDirs: ['src'],
      pages: [{ name: 'test', source: 'src/page.tsx', export: 'testPage' }],
    }),
  );
  mkdirSync(root + '/src');
  writeFileSync(
    root + '/src/page.tsx',
    "import {definePage} from '@anseronui/ui'; import {Example} from './view'; export const testPage=definePage('test',Example);",
  );
  writeFileSync(
    root + '/src/view.tsx',
    "import {useState as state,Text} from '@anseronui/ui'; export function Example(){ if (Math.random()) return null; const [n]=state(1); return <Text>{n}</Text>; }",
  );
  writeFileSync(root + '/src/unused.ts', "export const bad: number = 'oops';");
  assert.deepEqual(cli('check', '--config', config, '--config-only').stages, ['config']);
  const run = spawnSync(process.execPath, ['scripts/anseronui.mjs', 'check', '--config', config, '--json'], {
    encoding: 'utf8',
  });
  assert.equal(run.status, 1, run.stdout + run.stderr);
  const { diagnostics } = JSON.parse(run.stdout);
  assert(diagnostics.some((d) => d.code === 'TS2322' && d.file.endsWith('/unused.ts')));
  const hook = diagnostics.find((d) => d.code === 'HOOK_AFTER_EARLY_RETURN');
  assert(
    hook?.file.endsWith('/view.tsx') && hook.component === 'Example' && hook.facts.length && hook.suggestion,
    run.stdout,
  );
});
test('route parameters, controlled input, and snapshots are observed in a real flow', () => {
  const [result] = cli('simulate', 'flows/input.flow.yaml').results;
  assert(result.trace.find((s) => s.op === 'diff').changed.length > 0);
  assert.equal(result.snapshots[0].find((n) => n.props.testID === 'form-draft').props.value, '');
});
