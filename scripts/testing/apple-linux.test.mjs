import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { suites } from './suites.mjs';

test('Linux probes compile each production renderer and execute Swift and Canvas assertions', () => {
  for (const [name, file] of [['ios-linux', 'AnseronUIRenderIOS/Renderer.swift'], ['macos-linux', 'AnseronUIRenderMacOS/Protocol.swift']]) {
    const [swift, protocol, cc, canvas] = suites[name];
    assert.equal(swift[0], 'swiftc');
    assert.ok(swift.some(arg => arg.endsWith(file)));
    assert.deepEqual(protocol, [swift.at(-1)]);
    assert.ok(cc.includes('-lcairo'));
    assert.deepEqual(canvas, [cc.at(-1), `.verification/tests/${name}/canvas.png`]);
  }
});

test('only experimental pushes substitute Linux probes for the native Apple suites', () => {
  const { jobs } = parse(readFileSync('.github/workflows/tests.yml', 'utf8'));
  assert.deepEqual(jobs && jobs.runtime.strategy['fail-fast'], false);
  const workflow = parse(readFileSync('.github/workflows/tests.yml', 'utf8'));
  assert.deepEqual(workflow.on.push.branches, ['**']);
  assert.deepEqual(workflow.on.push['tags-ignore'], ['v*']);
  const condition = "github.event_name == 'push' && github.ref == 'refs/heads/experiment/linux-apple-ci'";
  const matrix = jobs.runtime.strategy.matrix.suite;
  assert.ok(matrix.startsWith('${{ fromJSON(' + condition + ' && '));
  const [experiment, normal] = [...matrix.matchAll(/'(\[.*?\])'/g)].map(match => JSON.parse(match[1]));
  assert.deepEqual(normal, ['layout', 'native', 'wasm', 'web', 'ios', 'macos']);
  assert.deepEqual(experiment, [...normal.slice(0, 4), 'ios-linux', 'macos-linux']);
  assert.ok(jobs.complete.name.includes(condition + " && 'Linux experiment gate' || 'Full test gate'"));
  assert.ok(jobs.complete.needs.includes('runtime'));
  assert.ok(jobs.harmony.if.includes('!(' + condition + ')'));
});
