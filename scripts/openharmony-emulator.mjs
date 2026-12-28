import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { createReadStream, closeSync, existsSync, mkdirSync, openSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { command } from './testing/process.mjs';

export const oniroEmulator = Object.freeze({
  release: 'v7.0.7', arch: 'arm64', api: 26,
  url: 'https://github.com/eclipse-oniro4openharmony/device_board_oniro/releases/download/v7.0.7/oniro_emulator_arm64.zip',
  sha256: '8f7b373fc3068bb37ab3cc09fa1b2661bee9434503c5e53afba47fcabecafcb3',
});

export async function verifyOniroArchive(path, expected = oniroEmulator.sha256) {
  const digest = createHash('sha256');
  for await (const chunk of createReadStream(path)) digest.update(chunk);
  const actual = digest.digest('hex');
  if (actual !== expected) throw new Error(`Oniro emulator archive SHA-256 mismatch. Expected ${expected}, received ${actual}`);
  return actual;
}

export function hdcCommand(hdcPath, args) {
  const result = spawnSync(hdcPath, args, { encoding: 'utf8', timeout: 90_000, maxBuffer: 16 * 1024 * 1024 });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`hdc ${args.join(' ')} failed (${result.status}) ${result.stderr || result.stdout}`);
  return result.stdout?.trim() ?? '';
}

export function emulatorArgs() {
  // This guest matches the renderer's aarch64-linux-ohos AOT and native library.
  // Hosted runners have no ARM64 KVM. TCG works on an x86_64 Ubuntu host.
  return ['--headless', '-a', 'tcg', '-s', '4', '-m', '4096', '--audio', 'none'];
}

export async function installOpenHarmonyEmulator(output = resolve('.verification/openharmony')) {
  const archive = resolve(process.env.OPENHARMONY_EMULATOR_ARCHIVE ?? '.verification/cache/oniro-v7.0.7-arm64.zip');
  mkdirSync(dirname(archive), { recursive: true });
  if (!existsSync(archive)) {
    const partial = archive + '.partial';
    await command('curl', ['--fail', '--location', '--retry', '3', '--connect-timeout', '30', '--output', partial, oniroEmulator.url]);
    await verifyOniroArchive(partial);
    renameSync(partial, archive);
  }
  await verifyOniroArchive(archive);
  // Only the verified archive is cached. Never reuse a previous guest's userdata.
  const root = join(output, 'emulator');
  rmSync(root, { recursive: true, force: true });
  mkdirSync(root, { recursive: true });
  await command('unzip', ['-q', archive, '-d', root]);
  const launcher = join(root, 'images/run.sh');
  if (!existsSync(launcher)) throw new Error('Pinned Oniro emulator archive is missing images/run.sh.');
  return launcher;
}

export async function withOpenHarmonyEmulator(run, { hdcPath, output = resolve('.verification/openharmony') } = {}) {
  if (process.platform !== 'linux') throw new Error('The OpenHarmony CI suite requires a Linux host, QEMU ARM64 and the Linux OpenHarmony SDK.');
  if (!hdcPath) throw new Error('OpenHarmony CI requires an explicit hdc path.');
  mkdirSync(output, { recursive: true });
  const result = { ...oniroEmulator, target: '127.0.0.1:55555', accelerator: 'tcg', status: 'running', checks: [] };
  const report = () => writeFileSync(join(output, 'emulator.json'), JSON.stringify(result, null, 2) + '\n');
  let child, spawnError, cancelled = false;
  let log;
  const terminate = signal => {
    if (child?.pid && child.exitCode === null && child.signalCode === null) {
      try { process.kill(-child.pid, signal); } catch (error) { if (error.code !== 'ESRCH') throw error; }
    }
  };
  const interrupt = () => { cancelled = true; terminate('SIGTERM'); };
  const assertAlive = () => {
    if (cancelled) throw new Error('OpenHarmony suite cancelled.');
    if (spawnError) throw spawnError;
    if (child.exitCode !== null || child.signalCode !== null) throw new Error(`OpenHarmony QEMU exited (${child.exitCode ?? child.signalCode}). See qemu.log.`);
  };
  const shell = (...args) => hdcCommand(hdcPath, ['-t', result.target, 'shell', ...args]);
  try {
    const launcher = await installOpenHarmonyEmulator(output);
    log = openSync(join(output, 'qemu.log'), 'w');
    child = spawn('bash', [launcher, ...emulatorArgs()], { cwd: dirname(launcher), detached: true, stdio: ['ignore', log, log] });
    child.on('error', error => { spawnError = error; });
    process.on('SIGINT', interrupt); process.on('SIGTERM', interrupt);
    const deadline = Date.now() + 30 * 60_000;
    let ready = false;
    let lastError;
    while (Date.now() < deadline) {
      assertAlive();
      try {
        hdcCommand(hdcPath, ['tconn', result.target]);
        if (shell('param', 'get', 'bootevent.boot.completed') === 'true') { ready = true; break; }
      } catch (error) { lastError = String(error); }
      console.log('Waiting for OpenHarmony ARM64 boot under TCG');
      await sleep(5_000);
    }
    if (!ready) throw new Error(`OpenHarmony boot timed out. ${lastError ?? 'Boot completion was never reported'}`);
    const api = Number(shell('param', 'get', 'const.ohos.apiversion'));
    if (api !== oniroEmulator.api) throw new Error(`Expected OpenHarmony API ${oniroEmulator.api}, received ${api}.`);
    result.system = shell('uname', '-a');
    if (!/aarch64/.test(result.system)) throw new Error('OpenHarmony guest architecture does not match ARM64 HAP.');
    result.checks.push('ARM64 guest booted with expected API');
    ready = false;
    for (let attempt = 0; attempt < 120; attempt++) {
      assertAlive();
      shell('power-shell', 'wakeup');
      if (/success/i.test(shell('aa', 'start', '-b', 'com.ohos.settings', '-a', 'MainAbility'))) { ready = true; break; }
      await sleep(3_000);
    }
    if (!ready) throw new Error('OpenHarmony keyguard did not become ready for application launch.');
    result.checks.push('guest accepts native ability launches');
    report();
    await run({ target: result.target, shell, hdc: args => hdcCommand(hdcPath, ['-t', result.target, ...args]), output });
    assertAlive();
    result.status = 'passed';
  } catch (error) {
    result.status = 'failed'; result.error = String(error);
    // Action annotations keep the first failure visible without downloading logs.
    console.error('::error::' + String(error).replaceAll('\n', '%0A'));
    throw error;
  } finally {
    if (child?.pid && !spawnError) {
      try { writeFileSync(join(output, 'hilog.txt'), shell('hilog', '-x')); } catch {}
      terminate('SIGTERM');
      for (let i = 0; i < 50 && child.exitCode === null && child.signalCode === null; i++) await sleep(100);
      terminate('SIGKILL');
    }
    process.off('SIGINT', interrupt); process.off('SIGTERM', interrupt);
    if (log !== undefined) closeSync(log);
    result.finishedAt = new Date().toISOString(); report();
  }
  return result;
}
