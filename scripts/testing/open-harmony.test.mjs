import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { oniroEmulator, verifyOniroArchive, emulatorArgs, withOpenHarmonyEmulator } from '../openharmony-emulator.mjs';
import { prepareOpenHarmonyProject, layoutNodes, controlCenter, launchProbe, waitForControl, screenshotArgs, layoutArgs } from '../test-openharmony.mjs';
import { withoutShareKit } from '../harmony-app.mjs';
import { harmonySdkApi } from '../harmony-sdk.mjs';
import { suites } from './suites.mjs';

test('OpenHarmony pins an ARM64 guest matching the production AOT target', () => {
  assert.equal(oniroEmulator.release, 'v7.0.7');
  assert.equal(oniroEmulator.api, 26);
  assert.equal(oniroEmulator.arch, 'arm64');
  assert.match(oniroEmulator.url, /eclipse-oniro4openharmony\/device_board_oniro\/releases\/download\/v7\.0\.7\/oniro_emulator_arm64\.zip$/);
  assert.equal(oniroEmulator.sha256, '8f7b373fc3068bb37ab3cc09fa1b2661bee9434503c5e53afba47fcabecafcb3');
  assert.deepEqual(emulatorArgs().slice(0, 3), ['--headless', '-a', 'tcg']);
});

test('archive verification streams and rejects changed or missing data', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'anseronui-open-harmony-'));
  const path = join(directory, 'image.zip');
  const bytes = Buffer.from('test-only emulator archive');
  const expected = createHash('sha256').update(bytes).digest('hex');
  try {
    writeFileSync(path, bytes);
    assert.equal(await verifyOniroArchive(path, expected), expected);
    await assert.rejects(verifyOniroArchive(path), /SHA-256 mismatch/);
    writeFileSync(path, 'changed');
    await assert.rejects(verifyOniroArchive(path, expected), /SHA-256 mismatch/);
    await assert.rejects(verifyOniroArchive(path + '.missing', expected), /ENOENT/);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('OpenHarmony opt-in preserves the default API 21 SDK requirement', () => {
  assert.equal(harmonySdkApi({apiVersion: 21}, {}), 21);
  assert.throws(() => harmonySdkApi({apiVersion: 23}, {}), /API 21/);
  assert.equal(harmonySdkApi({apiVersion: 23}, {ANSERONUI_OPENHARMONY_CI:'1'}), 23);
  for (const apiVersion of [20, 21, 26, undefined]) assert.throws(() => harmonySdkApi({apiVersion}, {ANSERONUI_OPENHARMONY_CI:'1'}), /API 23/);
});

test('the isolated test project uses OpenHarmony and packages ARM64 only', () => {
  const directory = mkdtempSync(join(tmpdir(), 'anseronui-open-harmony-project-'));
  const original = readFileSync('scripts/templates/app/platforms/harmony/build-profile.json5', 'utf8');
  try {
    cpSync('scripts/templates/app/platforms/harmony', directory, {recursive:true});
    prepareOpenHarmonyProject(directory, 'org.anseronui.ci');
    assert.equal(JSON.parse(readFileSync(join(directory, 'AppScope/app.json5'), 'utf8')).app.bundleName, 'org.anseronui.ci');
    const profile = JSON.parse(readFileSync(join(directory, 'build-profile.json5'), 'utf8')).app.products[0];
    assert.equal(profile.runtimeOS, 'OpenHarmony');
    assert.equal(profile.compileSdkVersion, 23);
    assert.equal(profile.compatibleSdkVersion, 21);
    const entry = JSON.parse(readFileSync(join(directory, 'entry/build-profile.json5'), 'utf8'));
    assert.deepEqual(entry.buildOption.externalNativeOptions.abiFilters, ['arm64-v8a']);
    assert.deepEqual(JSON.parse(readFileSync(join(directory, 'entry/src/main/module.json5'), 'utf8')).module.deviceTypes, ['default']);
    assert.equal(readFileSync('scripts/templates/app/platforms/harmony/build-profile.json5', 'utf8'), original);
  } finally { rmSync(directory, {recursive:true, force:true}); }
});

test('interaction helpers read real native bounds and reject absent controls', () => {
  const nodes = layoutNodes({children:[{attributes:{id:'smoke-count',text:'Count: 1'}}, {children:[{attributes:{id:'button',bounds:'[10,20][110,60]'}}]}]});
  assert.equal(nodes.get('smoke-count').text, 'Count: 1');
  assert.deepEqual(controlCenter(nodes.get('button')), ['60','40']);
  for (const node of [undefined, {}, {bounds:'[0,0][0,0]'}, {bounds:'[10,10][1,1]'}]) assert.throws(() => controlCenter(node), /visible bounds/);
});

test('OpenHarmony omits ShareKit capability and invocation but retains other services', () => {
  for (const file of ['HarmonyServices', 'HarmonyHost']) {
    const source = readFileSync('packages/render-harmony/src/main/ets/' + file + '.ets', 'utf8');
    if (file === 'HarmonyServices') { assert.match(source, /@kit.ShareKit/); assert.match(source, /case 'share'/); }
    const generated = withoutShareKit(source, file + '.ets');
    assert.doesNotMatch(generated, /@kit.ShareKit|systemShare|case 'share'/);
    for (const name of ['secureStorage', 'location', 'transfers', 'haptics']) {
      assert.ok(generated.includes("case '" + name + "'"));
    }
    if (file === 'HarmonyServices') assert.match(generated, /await asset.add/);
    assert.equal(withoutShareKit(generated), generated);
  }
});

test('Tests always requires OpenHarmony independently of the optional HarmonyOS device', () => {
  const { jobs } = parse(readFileSync('.github/workflows/tests.yml', 'utf8'));
  assert.deepEqual(jobs.openharmony, { uses: './.github/workflows/openharmony.yml' });
  assert.ok(jobs.complete.needs.includes('openharmony'));
  const workflow = parse(readFileSync(jobs.openharmony.uses, 'utf8'));
  assert.deepEqual(Object.keys(workflow.on), ['workflow_call']);
  assert.equal(workflow.concurrency, undefined);
  assert.equal(workflow.jobs.renderer.if, undefined);
});

test('OpenHarmony on Ubuntu runs the registered runtime suite and retains diagnostic evidence', () => {
  const workflow = parse(readFileSync('.github/workflows/openharmony.yml', 'utf8'));
  const job = workflow.jobs.renderer;
  assert.equal(job['runs-on'], 'ubuntu-24.04');
  assert.equal(job['continue-on-error'], undefined);
  const install = job.steps.find(step => step.name === 'Install OpenHarmony SDK and command-line tools');
  assert.match(install.run, /export ONIRO_CMD_TOOLS_PATH="\$RUNNER_TEMP\/command-line-tools"/);
  assert.match(install.run, /export ONIRO_SDK_ROOT_DIR="\$RUNNER_TEMP\/setup-ohos-sdk"/);
  assert.equal(job.env.ONIRO_CMD_TOOLS_PATH, undefined);
  const runtime = job.steps.find(step => step.run === 'npm run test:ci -- openharmony');
  assert.equal(runtime.if, undefined);
  assert.equal(runtime['continue-on-error'], undefined);
  assert.ok(job.steps.some(step => step.with?.ref === '815e2f150314b6791389adc7e72fe5e926132df6'));
  const upload = job.steps.find(step => step.with?.name === 'test-openharmony-linux');
  assert.equal(upload.if, 'always()');
  assert.ok(upload.with.path.includes('.verification/tests/openharmony/'));
  assert.ok(upload.with.path.includes('.verification/openharmony/*.jpeg'));
  assert.ok(!upload.with.path.includes('emulator/'));
  assert.ok(suites.openharmony.some(step => step.includes('scripts/test-openharmony.mjs')));
  assert.ok(suites.unit.some(step => step.includes('test:build')));
});

test('unsupported hosts fail before downloading or starting a guest', {skip:process.platform === 'linux'}, async () => {
  await assert.rejects(withOpenHarmonyEmulator(() => {}), /Linux host/);
});

test('the probe retries a locked screen and surfaces other native launch failures', async () => {
  const build = { ability:'EntryAbility', bundleName:'org.anseronui.openharmony' };
  const responses = ['Error Code:10106102', 'start ability successfully.'];
  const shell = (...args) => {
    if (args[0] === 'power-shell') return '';
    assert.deepEqual(args, ['aa', 'start', '-a', build.ability, '-b', build.bundleName]);
    return responses.shift();
  };
  let waits = 0;
  await launchProbe(shell, build, async () => { waits++; });
  assert.equal(waits, 1);
  responses.push('Error Message: missing ability');
  await assert.rejects(launchProbe(shell, build), /missing ability/);
});

test('empty, stale and truncated UI dumps cannot satisfy renderer checks', async () => {
  const id = 'smoke-count';
  const updated = new Map([[id, { text: 'Count: 1' }]]);
  const responses = [() => JSON.parse(''), () => new Map(), () => new Map([[id, { text: 'Count: 10' }]]), () => updated];
  assert.equal(await waitForControl(() => responses.shift()(), id, 'Count: 1', { wait: async () => {} }), updated);
  assert.equal(responses.length, 0);
  await assert.rejects(waitForControl(() => JSON.parse('{'), id, 'Count: 1', { timeout: 0 }), /smoke-count.*SyntaxError/);
});

test('Oniro accepts device selection on the capture subcommand', async () => {
  const target = '127.0.0.1:55555';
  assert.deepEqual(layoutArgs(target), ['dump', 'layout', '--raw', '--device', target]);
  assert.deepEqual(screenshotArgs(target, 'out.jpeg'), ['screenshot', '--device', target, '-o', 'out.jpeg']);
  await assert.rejects(waitForControl(() => { throw Error('unknown option'); }, 'counter', '1'), /unknown option/);
});
