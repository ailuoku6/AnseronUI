import test from 'node:test';
import assert from 'node:assert/strict';
import { iosBenchmarkFlag, iosBenchmarkSettings } from '../ios-benchmark.mjs';
import { suites, validateSuite } from './suites.mjs';

test('iOS benchmark compilation requires an explicit option and ordinary builds clear the setting', () => {
  assert.deepEqual(iosBenchmarkSettings([]), ['ANSERONUI_BENCHMARK=']);
  for (const target of ['ios', 'ios-device']) {
    assert.deepEqual(iosBenchmarkSettings([iosBenchmarkFlag], target), ['ANSERONUI_BENCHMARK=ANSERONUI_BENCHMARK']);
  }
  assert.throws(() => iosBenchmarkSettings(['--benchmark-virtual-lsit']), /Unknown iOS/);
  assert.throws(() => iosBenchmarkSettings([iosBenchmarkFlag], 'android'), /requires an iOS target/);
});

test('iOS suite forwards the benchmark option only to the device test without changing the default suite', () => {
  const before = structuredClone(suites.ios);
  const benchmark = validateSuite('ios', [iosBenchmarkFlag]);
  assert.deepEqual(benchmark.at(-1), [process.execPath, 'scripts/test-ios.mjs', iosBenchmarkFlag]);
  assert.deepEqual(benchmark.slice(0, -1), before.slice(0, -1));
  assert.deepEqual(validateSuite('ios'), before);
  assert.throws(() => validateSuite('macos', [iosBenchmarkFlag]), /Unsupported suite options/);
  assert.throws(() => validateSuite('ios', ['--benchmark-virtual-lsit']), /Unsupported suite options/);
});
