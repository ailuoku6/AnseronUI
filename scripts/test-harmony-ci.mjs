import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { command } from './testing/process.mjs';

process.chdir(fileURLToPath(new URL('../', import.meta.url)));
const device = process.env.HARMONY_DEVICE;
const deviceArgs = device ? ['--device', device] : [];
const blocked = [];
const failures = [];
// Both manifests generate the same tracked demo entry and permission resources.
// Restore the original inputs even if the smoke build or device checks fail.
const originals = new Map();
for (const name of ['ets/pages/Index.ets', 'module.json5', 'resources/base/element/anseronui_permissions.json']) {
  const file = 'examples/native/harmony/entry/src/main/' + name;
  originals.set(file, await readFile(file));
}
try {
  for (const [config, test] of [['anseronui.config.json', 'scripts/test-harmony-demo.mjs'], ['examples/harmony-smoke/anseronui.config.json', 'scripts/test-harmony.mjs']]) {
    const main = config === 'anseronui.config.json';
    await command(process.execPath, ['scripts/anseronui.mjs', 'build', 'harmony', '--config', config], { env: { ...process.env, ANSERONUI_SCROLL_TRACE: main ? '1' : '0' } });
    await command(process.execPath, ['scripts/anseronui.mjs', 'run', 'harmony', '--no-build', '--config', config, ...deviceArgs]);
    // A scroll regression must fail the suite without suppressing independent component evidence.
    if (main) {
      try {
        await command(process.execPath, ['scripts/test-harmony-virtual-list.mjs', ...(device ? [device] : [])],
          { env: { ...process.env, ANSERONUI_DEMO_STARTED: '1' } });
      }
      catch (error) { failures.push(error); }
    }
    await command(process.execPath, [test, ...(device ? [device] : [])],
      main ? {} : { env: { ...process.env, ANSERONUI_DEMO_STARTED: '1' } });
    // The acceptance runner records OS entitlement/quota blocks separately. A
    // full CI gate cannot silently count those as a complete device pass.
    const report = JSON.parse(await readFile(`.verification/harmony/acceptance/${test.includes('-demo') ? 'main-results' : 'results'}.json`, 'utf8'));
    blocked.push(...(report.blocked ?? []));
  }
} finally {
  for (const [file, contents] of originals) await writeFile(file, contents);
}
if (blocked.length) failures.push(new Error('HarmonyOS acceptance blocked: ' + blocked.join('; ')));
if (failures.length) throw new AggregateError(failures, 'HarmonyOS device regression');
