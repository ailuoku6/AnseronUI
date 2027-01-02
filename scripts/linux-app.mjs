import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: 'inherit', ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} failed (${result.status ?? result.signal})`);
}

export function buildLinux({ framework, app, config, core, standalone = false, tests = false }) {
  if (process.platform !== 'linux' || process.arch !== 'x64') throw new Error('Linux desktop applications currently require an x64 Linux build host.');
  const manifest = JSON.parse(readFileSync(join(core, 'manifest.json'), 'utf8'));
  if (manifest.target !== 'linux-x64' || manifest.targetIdentity?.minimumGlibc !== '2.34') throw new Error('Core is not a Linux x64 glibc 2.34 build.');
  const destination = join(app, '.verification/linux');
  const build = join(destination, 'build');
  const executable = join(build, 'anseronui-linux-host');
  mkdirSync(build, { recursive: true });
  run('cmake', ['-S', join(framework, 'packages/render-linux'), '-B', build, `-DANSERONUI_CORE_ARCHIVE=${join(core, 'entry.lib.a')}`, '-DCMAKE_BUILD_TYPE=Debug', `-DANSERONUI_RENDERER_TESTS=${tests ? 'ON' : 'OFF'}`]);
  run('cmake', ['--build', build, '--parallel']);
  copyFileSync(join(core, 'manifest.json'), join(destination, 'core.manifest.json'));
  const pages = config.pages.map(page => ({ ...page, name: page.name ?? page.source.split('/').slice(-2, -1)[0] }));
  writeFileSync(join(destination, 'app.json'), JSON.stringify({ buildId: config.buildId, applicationId: config.app?.applicationId ?? 'org.anseronui.demo.linux', name: config.app?.name ?? 'AnseronUI', pages }, null, 2) + '\n');
  if (!standalone) writeFileSync(join(app, '.verification/linux/command.txt'), `${executable} ${manifest.buildId} ${pages[0]?.name} ${config.app?.applicationId ?? 'org.anseronui.demo.linux'}\n`);
  return executable;
}

export function runLinux(app, config, { dryRun = false } = {}) {
  const executable = join(app, '.verification/linux/build/anseronui-linux-host');
  const coreManifest = JSON.parse(readFileSync(join(app, '.verification/core-linux-x64/manifest.json'), 'utf8'));
  const page = config.pages[0]?.name ?? config.pages[0]?.source.split('/').slice(-2, -1)[0];
  const applicationId = config.app.applicationId;
  if (dryRun) { console.log(JSON.stringify({ platform: 'linux', build: true, applicationId, page, executable }, null, 2)); return; }
  run(executable, [coreManifest.buildId, page, applicationId], { cwd: app });
}
