import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { desktopCoreTargets } from '../native-targets.mjs';

const root = resolve('.');
const output = resolve('.verification/tests/desktop-core');
mkdirSync(output, { recursive: true });
for (const [name, target] of Object.entries(desktopCoreTargets)) {
  const manifestPath = resolve(`.verification/core-${name}/manifest.json`);
  const archive = resolve(`.verification/core-${name}/entry.lib.a`);
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  if (manifest.target !== name || manifest.targetIdentity?.platform !== target.platform || manifest.targetIdentity?.arch !== target.arch) {
    throw new Error(`${name} Core manifest identity mismatch`);
  }
  if (statSync(archive).size === 0) throw new Error(`${name} Core archive is empty`);
  const executable = resolve(output, name === 'windows-x64' ? 'probe.exe' : 'probe');
  const env = { ...process.env, ZIG_GLOBAL_CACHE_DIR: resolve('.verification/zig-cache'), ZIG_LOCAL_CACHE_DIR: resolve('.verification/zig-local-cache') };
  const systemLibraries = name === 'windows-x64' ? ['-ladvapi32', '-liphlpapi', '-lws2_32', '-lwinpthread'] : ['-pthread', '-lm'];
  const args = ['cc', '-target', target.bridgeTriple, '-I', 'packages/core/native/include',
    'packages/core/native/transport.c', 'scripts/testing/desktop-core-smoke.c', archive, ...systemLibraries, '-o', executable];
  const result = spawnSync('zig', args, { cwd: root, env, encoding: 'utf8' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`Failed linking ${name} smoke executable\n${result.stdout}${result.stderr}`);
  if ((target.platform === 'windows' ? 'win32' : target.platform) === process.platform && target.arch === process.arch) {
    const smoke = spawnSync(executable, [], { cwd: root, env, encoding: 'utf8' });
    if (smoke.error) throw smoke.error;
    if (smoke.status !== 0) throw new Error(`${name} Core lifecycle probe failed (${smoke.status})\n${smoke.stdout}${smoke.stderr}`);
    console.log(`${name} Core lifecycle ran on the native runner`);
  }
  console.log(`${name} Core archive linked: ${executable}`);
}
