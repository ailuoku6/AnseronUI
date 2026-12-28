import assert from 'node:assert/strict';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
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

export const openHarmonyServicesSource = `export interface StandardArgs { namespace?: string; key?: string; value?: string; text?: string; url?: string; taskId?: string; id?: string; module?: string; method?: string; file?: Object; headers?: Object; style?: string; type?: string; }\nexport class HarmonyServices {\n  constructor(context: Object, emit: (module: string, value: Object) => void) {}\n  supports(module: string, method?: string): boolean { return false; }\n  async invoke(module: string, method: string, args: StandardArgs, setCancel: (cancel: () => void) => void): Promise<Object | null> { throw new Error('UNSUPPORTED: ' + module + '.' + method); }\n  watchLocation(enabled: boolean): void {}\n  dispose(): void {}\n}\n`;

async function main() {
  process.chdir(fileURLToPath(new URL('../', import.meta.url)));
  if (process.platform !== 'linux') throw new Error('OpenHarmony runtime CI requires Linux, QEMU ARM64 and OpenHarmony 6.1 SDK.');
  if (process.env.ANSERONUI_OPENHARMONY_CI !== '1') throw new Error('Set ANSERONUI_OPENHARMONY_CI=1 for the isolated OpenHarmony test build.');
  const tools = harmonyTools();
  const root = resolve('.'), output = resolve('.verification/openharmony');
  const app = join(output, 'app'), project = join(app, 'platforms/harmony');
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
  buildHarmony({ framework: root, app, config, core: resolve('.verification/core-harmony'), standalone: true, openHarmonyServicesSource });
  const build = JSON.parse(readFileSync(join(app, '.verification/harmony/build.json'), 'utf8'));
  assert.ok(build.signed, 'OpenHarmony CI requires an offline SDK-test-signed HAP');
  await withOpenHarmonyEmulator(async ({ shell, hdc, target }) => {
    const checks = [];
    const result = { status: 'running', target, sdkApi: 23, guestApi: 26, checks,
      unavailable: ['OpenHarmony system-service bridges not used by this renderer suite', 'HarmonyOS-only APIs and entitlements', 'camera, Bluetooth, NFC and physical-device performance'] };
    const save = () => writeFileSync(join(output, 'renderer.json'), JSON.stringify(result, null, 2) + '\n');
    function snapshot(name) {
      const remote = '/data/local/tmp/anseronui-ci-layout.json', local = join(output, name + '.json');
      shell('uitest', 'dumpLayout', '-p', remote); hdc(['file', 'recv', remote, local]);
      return layoutNodes(JSON.parse(readFileSync(local, 'utf8')));
    }
    async function expect(name, id, value) {
      const deadline = Date.now() + 120_000;
      let nodes;
      do {
        nodes = snapshot(name);
        if (nodes.get(id)?.text?.includes(value)) return nodes;
        await sleep(1_000);
      } while (Date.now() < deadline);
      assert.fail(`${id} expected ${JSON.stringify(value)}, received ${JSON.stringify(nodes.get(id))}`);
    }
    const click = (nodes, id) => shell('uitest', 'uiInput', 'click', ...controlCenter(nodes.get(id)));
    function screenshot(name) {
      const remote = '/data/local/tmp/anseronui-ci.jpeg';
      shell('snapshot_display', '-f', remote); hdc(['file', 'recv', remote, join(output, name + '.jpeg')]);
      assert.ok(readFileSync(join(output, name + '.jpeg')).length > 1000, 'Screenshot is missing or empty');
    }
    try {
      assert.match(hdc(['install', '-r', build.hap]), /success/i);
      assert.match(shell('aa', 'start', '-a', build.ability, '-b', build.bundleName), /success/i);
      let nodes = await expect('initial', 'smoke-count', 'Count: 0');
      screenshot('initial'); checks.push('production ArkUI renderer displays initial AOT state'); save();
      click(nodes, 'smoke-increment');
      nodes = await expect('increment', 'smoke-count', 'Count: 1');
      checks.push('native click reaches Core and updates rendered state'); save();
      const center = controlCenter(nodes.get('smoke-input'));
      shell('uitest', 'uiInput', 'inputText', ...center, 'OpenHarmony');
      nodes = await expect('input', 'smoke-echo', 'Input: OpenHarmony');
      checks.push('controlled native TextInput updates Core and rendered echo'); save();
      shell('uitest', 'uiInput', 'keyEvent', 'Back');
      nodes = await expect('keyboard-dismissed', 'smoke-count', 'Count: 1');
      click(nodes, 'smoke-push');
      nodes = await expect('details', 'smoke-detail', '路由参数');
      assert.ok(nodes.get('smoke-detail').text.includes('"count":1'));
      checks.push('router push preserves JSON parameters'); save();
      click(nodes, 'smoke-back');
      nodes = await expect('retained', 'smoke-count', 'Count: 1');
      assert.ok(nodes.get('smoke-echo').text.includes('OpenHarmony'));
      checks.push('router pop retains count and input state');
      screenshot('retained');
      result.status = 'passed';
    } catch (error) { result.status = 'failed'; result.error = String(error); throw error; }
    finally { result.finishedAt = new Date().toISOString(); save(); }
  }, { hdcPath: tools.hdc, output });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
