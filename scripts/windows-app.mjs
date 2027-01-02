import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: 'inherit', ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} failed (${result.status ?? result.signal})`);
}

export function buildWindows({ framework, app, config, core, standalone = false }) {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('Windows desktop applications currently require an x64 Windows build host.');
  const manifest = JSON.parse(readFileSync(join(core, 'manifest.json'), 'utf8'));
  if (manifest.target !== 'windows-x64' || manifest.targetIdentity?.abi !== 'gnu') throw new Error('Core is not a Windows x64 GNU archive.');
  const destination = join(app, '.verification/windows');
  const native = join(destination, 'native');
  const publish = join(destination, 'publish');
  mkdirSync(native, { recursive: true }); mkdirSync(publish, { recursive: true });
  run('zig', ['cc', '-target', 'x86_64-windows-gnu', '-shared', '-Wl,--export-all-symbols', '-I', join(framework, 'packages/core/native/include'),
    join(framework, 'packages/core/native/transport.c'), join(core, 'entry.lib.a'), '-ladvapi32', '-liphlpapi', '-lws2_32', '-lwinpthread', '-o', join(native, 'anseronui.dll')]);
  run('dotnet', ['publish', join(framework, 'packages/render-windows/AnseronUI.WindowsHost.csproj'), '--configuration', 'Debug', '--runtime', 'win-x64', '--self-contained', 'true', '--output', publish,
    '-p:Platform=x64', '-p:WindowsAppSDKSelfContained=true', '-p:WindowsPackageType=None']);
  copyFileSync(join(native, 'anseronui.dll'), join(publish, 'anseronui.dll'));
  copyFileSync(join(core, 'manifest.json'), join(destination, 'core.manifest.json'));
  const pages = config.pages.map(page => ({ ...page, name: page.name ?? page.source.split('/').slice(-2, -1)[0] }));
  writeFileSync(join(destination, 'app.json'), JSON.stringify({ buildId: config.buildId, applicationId: config.app?.applicationId ?? 'org.anseronui.demo.windows', name: config.app?.name ?? 'AnseronUI', pages }, null, 2) + '\n');
  return join(publish, 'AnseronUI.WindowsHost.exe');
}

export function runWindows(app, config, { smoke = false, regression = false } = {}) {
  const executable = join(app, '.verification/windows/publish/AnseronUI.WindowsHost.exe');
  const coreManifest = JSON.parse(readFileSync(join(app, '.verification/core-windows-x64/manifest.json'), 'utf8'));
  const page = config.pages[0]?.name ?? config.pages[0]?.source.split('/').slice(-2, -1)[0];
  run(executable, [coreManifest.buildId, page, config.app.applicationId, ...(regression ? ['--renderer-test'] : [])], {
    cwd: app,
    timeout: smoke || regression ? 60000 : undefined,
    env: { ...process.env, ...((smoke || regression) ? { ANSERONUI_SMOKE_RESULT_PATH: join(app, '.verification/windows/smoke.log') } : {}), ...(smoke ? { ANSERONUI_SMOKE_EXIT: '1' } : {}) },
  });
}
