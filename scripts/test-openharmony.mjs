import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { buildHarmony, harmonyTools, readHarmonyJSON5 } from './harmony-app.mjs';
import { command } from './testing/process.mjs';
import { withOpenHarmonyEmulator } from './openharmony-emulator.mjs';

export function prepareOpenHarmonyProject(project, bundleName = 'org.anseronui.openharmony') {
  const appFile = join(project, 'AppScope/app.json5');
  const appMetadata = readHarmonyJSON5(appFile);
  appMetadata.app.bundleName = bundleName;
  writeFileSync(appFile, JSON.stringify(appMetadata, null, 2) + '\n');
  const edit = (file, update) => {
    const path = join(project, file), value = readHarmonyJSON5(path);
    update(value); writeFileSync(path, JSON.stringify(value, null, 2) + '\n');
  };
  edit('build-profile.json5', profile => {
    for (const product of profile.app.products) {
      Object.assign(product, { runtimeOS: 'OpenHarmony', compileSdkVersion: 23, compatibleSdkVersion: 21, targetSdkVersion: 23 });
    }
  });
  for (const file of ['oh-package.json5', 'hvigor/hvigor-config.json5']) edit(file, value => { value.modelVersion = '5.1.0'; });
  edit('entry/build-profile.json5', value => { value.buildOption.externalNativeOptions.abiFilters = ['arm64-v8a']; });
  edit('entry/src/main/module.json5', value => { value.module.deviceTypes = ['default']; });
}

export function layoutNodes(tree) {
  const nodes = new Map();
  function visit(node) {
    if (node.attributes?.id) nodes.set(node.attributes.id, node.attributes);
    for (const child of node.children ?? []) visit(child);
  }
  visit(tree);
  return nodes;
}

export function controlCenter(node) {
  const b = node?.bounds?.match(/-?\d+(?:\.\d+)?/g)?.map(Number);
  assert.ok(b?.length === 4 && b.every(Number.isFinite) && b[2] > b[0] && b[3] > b[1], 'Control has no visible bounds');
  return [String(Math.round((b[0] + b[2]) / 2)), String(Math.round((b[1] + b[3]) / 2))];
}

// Check the actual target ability. Some images name Settings' entry differently.
// A locked, freshly booted guest can refuse launches with a zero hdc exit code.
export async function launchProbe(shell, build, wait = sleep) {
  for (let i = 0; i < 120; i++) {
    shell('power-shell', 'wakeup');
    const reply = shell('aa', 'start', '-a', build.ability, '-b', build.bundleName);
    if (/start ability successfully/i.test(reply) && !/error|failed/i.test(reply)) return;
    if (!/10106102|screen is locked/i.test(reply) || i === 119) {
      throw new Error('OpenHarmony launch failed: ' + reply);
    }
    await wait(3000);
  }
}

export async function waitForControl(snapshot, id, value, { wait = sleep, timeout = 120_000 } = {}) {
  const deadline = Date.now() + timeout;
  let last = 'No layout';
  do {
    try {
      const nodes = snapshot();
      const text = nodes.get(id)?.text?.replace(/\s/g, '');
      if (id === 'smoke-detail' ? text?.includes(value) : text === value.replace(/\s/g, '')) return nodes;
      last = 'received ' + JSON.stringify(nodes.get(id)) + ', IDs ' + [...nodes.keys()].slice(0, 15).join(', ');
    } catch (error) {
      // The system may still be registering the app window during the first dump.
      if (/unknown option|ENOENT/.test(String(error))) throw error;
      last = String(error).slice(0, 700);
    }
    if (Date.now() >= deadline) break;
    await wait(1500);
  } while (Date.now() < deadline);
  assert.fail(id + ' expected ' + JSON.stringify(value) + ', ' + last);
}

export const layoutArgs = target => ['dump', 'layout', '--raw', '--device', target];
export const screenshotArgs = (target, local) => ['screenshot', '--device', target, '-o', local];

async function main() {
  process.chdir(fileURLToPath(new URL('../', import.meta.url)));
  if (process.platform !== 'linux') throw new Error('OpenHarmony runtime CI requires Linux, QEMU ARM64 and OpenHarmony 6.1 SDK.');
  if (process.env.ANSERONUI_OPENHARMONY_CI !== '1') throw new Error('Set ANSERONUI_OPENHARMONY_CI=1 for the isolated OpenHarmony test build.');
  const tools = harmonyTools();
  const root = resolve('.'), output = resolve('.verification/openharmony');
  const app = join(output, 'app'), project = join(app, 'platforms/harmony');
  rmSync(output, { recursive: true, force: true });
  mkdirSync(app, { recursive: true });
  cpSync('scripts/templates/app/platforms/harmony', project, { recursive: true });
  const bundleName = 'org.anseronui.openharmony';
  prepareOpenHarmonyProject(project, bundleName);
  const configFile = 'examples/harmony-smoke/anseronui.config.json';
  const config = JSON.parse(readFileSync(configFile, 'utf8'));
  config.app = { applicationId: bundleName, name: 'AnseronUI OpenHarmony CI' };
  config.harmony.showPageTabs = false;
  // Compile the same TSX, Core runtime and C++/ArkTS renderer as the device suite.
  await command(process.execPath, ['scripts/build-core.mjs', 'harmony', configFile]);
  await command('oniro-app', ['sign'], { cwd: project });
  await command(process.env.HARMONY_OHPM ?? 'ohpm', ['install'], { cwd: project, env: tools.env });
  buildHarmony({ framework: root, app, config, core: resolve('.verification/core-harmony'), standalone: true });
  const build = JSON.parse(readFileSync(join(app, '.verification/harmony/build.json'), 'utf8'));
  assert.ok(build.signed, 'OpenHarmony CI requires an offline SDK-test-signed HAP');
  await withOpenHarmonyEmulator(async ({ shell, hdc, target }) => {
    const checks = [];
    const result = { status: 'running', target, sdkApi: 23, guestApi: 26, checks,
      unavailable: ['ShareKit (unavailable on OpenHarmony)', 'HarmonyOS-only APIs and entitlements', 'camera, Bluetooth, NFC and physical-device performance'] };
    const save = () => {
      writeFileSync(join(output, 'renderer.json'), JSON.stringify(result, null, 2) + '\n');
      console.log('::notice::OpenHarmony ' + result.status + ' ' + (checks.at(-1) ?? 'waiting for renderer'));
    };
    function snapshot(name) {
      // Oniro follows the path returned by uitest; -p is not portable across images.
      const raw = execFileSync('oniro-app', layoutArgs(target),
        { encoding: 'utf8', timeout: 60_000, maxBuffer: 16 * 1024 * 1024 });
      const { tree } = JSON.parse(raw);
      assert.ok(tree && typeof tree === 'object', 'Missing raw OpenHarmony UI tree');
      writeFileSync(join(output, name + '.json'), JSON.stringify(tree, null, 2) + '\n');
      return layoutNodes(tree);
    }
    const expect = (name, id, value) => waitForControl(() => snapshot(name), id, value);
    const click = (nodes, id) => shell('uitest', 'uiInput', 'click', ...controlCenter(nodes.get(id)));
    async function screenshot(name) {
      const local = join(output, name + '.jpeg');
      await command('oniro-app', screenshotArgs(target, local), { timeout: 120_000 });
      const bytes = readFileSync(local);
      assert.ok(bytes.length > 1000 && bytes.readUInt16BE(0) === 0xffd8, 'Invalid OpenHarmony screenshot');
    }
    try {
      assert.match(hdc(['install', '-r', build.hap]), /success/i);
      await launchProbe(shell, build);
      console.log('::notice::Signed HAP installed and EntryAbility started');
      let nodes = await expect('initial', 'smoke-count', 'Count: 0');
      await screenshot('initial'); checks.push('production ArkUI renderer displays initial AOT state'); save();
      click(nodes, 'smoke-increment');
      nodes = await expect('increment', 'smoke-count', 'Count: 1');
      await screenshot('increment');
      await command('/usr/bin/python3', ['scripts/testing/openharmony-pixels.py', output]);
      checks.push('native click reaches Core and updates rendered state'); save();
      const center = controlCenter(nodes.get('smoke-input'));
      for (const key of '123') shell('uitest', 'uiInput', 'inputText', ...center, key);
      nodes = await expect('input', 'smoke-echo', 'Input: 123');
      checks.push('controlled native TextInput updates Core and rendered echo'); save();
      click(nodes, 'smoke-increment');
      nodes = await expect('keyboard-dismissed', 'smoke-count', 'Count: 2');
      click(nodes, 'smoke-push');
      nodes = await expect('details', 'smoke-detail', '路由参数');
      assert.ok(nodes.get('smoke-detail').text.includes('"count":2'));
      checks.push('router push preserves JSON parameters'); save();
      click(nodes, 'smoke-back');
      nodes = await expect('retained', 'smoke-count', 'Count: 2');
      assert.equal(nodes.get('smoke-echo').text.replace(/\s/g, ''), 'Input:123');
      checks.push('router pop retains count and input state');
      await screenshot('retained');
      result.status = 'passed';
    } catch (error) {
      result.status = 'failed'; result.error = String(error);
      try { await screenshot('failure'); } catch {}
      throw error;
    }
    finally { result.finishedAt = new Date().toISOString(); save(); }
  }, { hdcPath: tools.hdc, output });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
