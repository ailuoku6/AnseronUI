import { test } from 'node:test';
import assert from 'node:assert/strict';
import { desktopCoreTargets } from '../native-targets.mjs';

test('Linux and Windows desktop Core targets pin native ABI and deployment baselines', () => {
  assert.deepEqual(desktopCoreTargets['linux-x64'], {
    triple: 'x86_64-linux-gnu', bridgeTriple: 'x86_64-linux-gnu',
    platform: 'linux', arch: 'x64', libc: 'glibc', minimumGlibc: '2.34',
  });
  assert.deepEqual(desktopCoreTargets['windows-x64'], {
    triple: 'x86_64-windows-gnu', bridgeTriple: 'x86_64-windows-gnu',
    platform: 'windows', arch: 'x64', abi: 'gnu', minimumOs: 'Windows 10',
  });
});
