import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, existsSync, cpSync, mkdirSync, symlinkSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const root = resolve('.');
function run(cmd, args, cwd = root, env = process.env) {
  const result = spawnSync(cmd, args, { cwd, env, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
  assert.equal(result.status, 0, `${cmd} ${args.join(' ')}\n${result.stdout}\n${result.stderr}`);
  return result.stdout;
}
test('packed SDK creates a portable app with all native templates and no private workspace imports', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'anseronui npm package '));
  try {
    // publish --dry-run passes npm_config_dry_run to lifecycle scripts. This local
    // pack must create a real archive so we can inspect it, even in that context.
    const [pack] = JSON.parse(run('npm', ['pack', '--dry-run=false', '--json', '--cache', join(directory, 'cache'), '--pack-destination', directory], root, { ...process.env, npm_config_dry_run: 'true' }));
    assert.ok(existsSync(join(directory, pack.filename)), 'npm pack must create its archive even under publish --dry-run');
    const paths = pack.files.map(file => file.path);
    assert.ok(paths.includes('LICENSE'));
    assert.ok(paths.includes('THIRD_PARTY_NOTICES.md'));
    assert.ok(paths.includes('dist/sdk/packages/devtools/src/panel/index.html'));
    assert.ok(paths.some(path => /^dist\/sdk\/packages\/devtools\/src\/panel\/assets\/.*\.js$/.test(path)));
    assert.ok(paths.includes('dist/sdk/packages/devtools/src/client.ts'));
    assert.ok(paths.includes('dist/sdk/packages/devtools/src/vite.ts'));
    for (const path of ['scripts/devtools-cli.mjs', 'packages/devtools/src/server.ts',
      'packages/devtools/src/commands.ts', 'packages/devtools/src/query.ts',
      'packages/devtools/instrumentation/index.mjs', 'packages/devtools/instrumentation/runtime.inc',
      'packages/devtools/instrumentation/editing.inc', 'packages/devtools/native/android.gradle']) {
      assert.ok(paths.includes('dist/sdk/' + path), `Missing packaged DevTools input: ${path}`);
    }
    assert.ok(!paths.some(path => path.endsWith('/.DS_Store')));
    for (const path of ['LICENSE', 'THIRD_PARTY_NOTICES.md',
      'docs/guides/project/app-icons.md', 'docs/guides/ui/styles.md', 'docs/guides/ui/virtual-list.md', 'docs/guides/navigation/page-lifecycle.md',
      'docs/reference/typescript.md', 'docs/reference/components.md', 'docs/guides/ui/component-composition.md',
      'docs/guides/ui/interactions.md', 'docs/guides/navigation/timers.md', 'docs/guides/services/native-services.md', 'docs/guides/services/native-extensions.md',
      'docs/diagnostics/devtools.md', 'docs/diagnostics/performance.md', 'docs/platforms/harmonyos.md',
      'formal/Replay.lean', 'formal/Resources.lean', 'formal/Ownership.lean', 'scripts/agent/ownership.mjs', 'scripts/agent/native-ownership.mjs', 'scripts/agent/memory.mjs', 'formal/Compiler.lean', 'formal/Business.lean', 'scripts/agent/terms.mjs', 'scripts/agent/state-proof.mjs', 'formal/lean-toolchain', 'scripts/agent/prove.mjs', 'scripts/agent/ts2lean.mjs',
      'scripts/agent/extensions.mjs', 'scripts/agent/business.mjs', 'scripts/agent/source-proofs.mjs',
      'scripts/templates/app/business.contracts.json', 'scripts/templates/app/.github/workflows/business.yml',
      'scripts/host-upgrade.mjs', 'scripts/hosts/ios/generate-project.py', 'scripts/hosts/ios/check-core.mjs',
      'scripts/hosts/ios/AnseronUIAppDelegate.swift', 'scripts/hosts/macos/AnseronUIAppDelegate.swift',
      'scripts/hosts/android/app.gradle', 'scripts/hosts/android/render.gradle', 'scripts/hosts/android/legacy-icons.gradle',
      'packages/render-android/src/main/java/org/anseronui/render/AnseronUIActivity.kt', 'packages/render-web/src/standalone.ts',
      'scripts/anseronui.mjs', 'scripts/templates/app/gitignore', 'scripts/harmony-app.mjs', 'scripts/harmony-library.mjs', 'scripts/harmony-sdk.mjs',
      'packages/render-harmony/src/main/ets/HarmonyMedia.ets', 'packages/render-harmony/src/main/ets/HarmonyVideoSurface.ets',
      'packages/render-harmony/src/main/ets/HarmonyApplicationServices.ets', 'packages/render-harmony/src/main/ets/HarmonyRadioServices.ets',
      'packages/render-harmony/src/main/cpp/bridge.cpp', 'packages/render-harmony/src/main/cpp/touch_policy.h',
      'scripts/templates/app/platforms/harmony/entry/src/main/ets/workability/WorkAbility.ets',
      'scripts/templates/app/platforms/harmony/entry/src/main/ets/ServiceSetup.ets',
      'scripts/templates/app/platforms/harmony/entry/src/main/cpp/types/libanseronui/Index.d.ts',
      'scripts/native-plugins.mjs', 'scripts/ios-benchmark.mjs', 'scripts/macos-app.mjs', 'scripts/app-icons.mjs', 'scripts/web-app.mjs', 'scripts/web-runtime.mjs', 'scripts/templates/app/platforms/macos/App.swift',
      'scripts/templates/app/assets/icons/app.png', 'scripts/templates/app/assets/icons/app-dark.png',
      'scripts/templates/app/assets/icons/app-tinted.png', 'scripts/templates/app/assets/icons/android-monochrome.xml',
      'packages/render-macos/Sources/AnseronUIRenderMacOS/Renderer.swift', 'packages/render-macos/Sources/AnseronUICoreC/module.modulemap',
      'scripts/templates/app/platforms/android/gradle/wrapper/gradle-wrapper.jar',
      'scripts/templates/app/platforms/android/LICENSE-Gradle',
      'packages/flexily/LICENSE', 'packages/core/native/split_bridge.c', 'packages/render-web/src/template-styles.d.ts',
      'packages/render-ios/Sources/AnseronUIRenderIOS/Renderer.swift',
      'packages/render-android/src/main/cpp/transport_jni.c', 'internal/toolchain/async-embedding.patch',
      'internal/toolchain/scriptc.vendor.json', 'internal/toolchain/scriptc/LICENSE',
      'internal/toolchain/scriptc/packages/compiler/src/index.ts',
      'internal/toolchain/scriptc/packages/runtime/src/scr_async.c',
      'internal/toolchain/scriptc/pnpm-lock.yaml']) {
      assert.ok(paths.includes('dist/sdk/' + path), `Missing packed asset: ${path}`);
    }
    assert.ok(!paths.some(path => path.endsWith('/ts2lean-extension-v1.mjs')));
    assert.ok(!paths.some(path => /(^|\/)(node_modules|\.git|\.verification)(\/|$)/.test(path)));
    assert.ok(paths.includes('dist/sdk/scripts/templates/app/AGENTS.md'));
    assert.ok(paths.includes('dist/sdk/scripts/templates/app/.agents/skills/anseronui-development/SKILL.md'));
    assert.ok(paths.includes('dist/sdk/scripts/templates/app/.agents/skills/anseronui-debugging/SKILL.md'));
    assert.ok(!paths.some(path => path.startsWith('dist/sdk/internal/verification/')));
    assert.ok(!paths.some(path => /\.(so|a|wasm)$/.test(path)));
    run('tar', ['-xzf', join(directory, pack.filename), '-C', directory]);
    const manifest = JSON.parse(readFileSync(join(directory, 'package/package.json'), 'utf8'));
    assert.equal(manifest.license, 'MIT');
    assert.equal(manifest.bin.anseronui, 'dist/sdk/scripts/anseronui.mjs');
    assert.ok(manifest.dependencies.tsx, 'DevTools server needs a published runtime TS loader');
    assert.equal(manifest.dependencies.pngjs, '7.0.0');
    assert.equal(manifest.dependencies.ts2lean, (await import('ts2lean')).version);
    // This fixture extracts the tarball without npm install. Supply the declared
    // image dependency locally, as npm would, so default icons can be checked offline.
    cpSync(join(root, 'node_modules/pngjs'), join(directory, 'package/node_modules/pngjs'), { recursive: true });
    const vendorRoot = 'dist/sdk/internal/toolchain/scriptc/';
    const vendor = JSON.parse(readFileSync(join(directory, 'package/dist/sdk/internal/toolchain/scriptc.vendor.json'), 'utf8'));
    for (const path of vendor.sdkFiles.filter(path => /(^|\/)(LICENSE[^/]*|SCRIPTC_LICENSE|THIRD_PARTY_NOTICES[^/]*|NOTICE[^/]*)$/.test(path))) {
      assert.ok(paths.includes(vendorRoot + path), `Missing third-party notice: ${path}`);
    }
    assert.match(readFileSync(join(directory, 'package', vendorRoot, 'packages/compiler/src/index.ts'), 'utf8'), /Modified by AnseronUI contributors/);
    assert.match(readFileSync(join(directory, 'package', vendorRoot, 'LICENSE'), 'utf8'), /Apache License/);
    assert.match(readFileSync(join(directory, 'package/dist/sdk/packages/flexily/LICENSE'), 'utf8'), /Copyright \(c\) 2026 Beorn/);
    const app = join(directory, 'PortableApp');
    run(process.execPath, [join(directory, 'package/dist/sdk/scripts/anseronui.mjs'), 'create', app]);
    const readme = readFileSync(join(app, 'README.md'), 'utf8');
    const iconDocs = 'node_modules/anseronui/dist/sdk/docs/guides/project/app-icons.md';
    assert.ok(readme.includes(`](${iconDocs})`));
    assert.ok(existsSync(join(directory, 'package', iconDocs.replace('node_modules/anseronui/', ''))));
    assert.ok(readme.includes('docs/platforms/harmonyos.md'));
    assert.ok(readme.includes('npx anseronui inspect sessions'));
    assert.ok(readme.includes('node_modules/anseronui/dist/sdk/docs/diagnostics/devtools.md'));
    assert.match(readme, /AI 开发入口.*AGENTS\.md/s);
    assert.ok(existsSync(join(app, 'AGENTS.md')));
    assert.ok(existsSync(join(app, '.agents/skills/anseronui-development/SKILL.md')));
    assert.ok(existsSync(join(app, '.agents/skills/anseronui-debugging/SKILL.md')));
    const config = JSON.parse(readFileSync(join(app, 'anseronui.config.json'), 'utf8'));
    assert.equal(config.schemaVersion, 2);
    assert.equal(config.pages[0].source, 'src/pages/home.tsx');
    assert.equal(config.app.icon.default, 'assets/icons/app.png');
    assert.deepEqual(readFileSync(join(app, config.app.icon.default)), readFileSync(join(directory, 'package/dist/sdk/scripts/templates/app/assets/icons/app.png')));
    const metadata = JSON.parse(readFileSync(join(app, 'package.json'), 'utf8'));
    assert.equal(metadata.dependencies.anseronui, pack.version);
    assert.equal(metadata.scripts.prove,'anseronui prove');
    assert.equal(metadata.scripts['prove:ci'],'anseronui prove --ci');
    assert.equal(metadata.scripts['prove:certify'],'anseronui prove --certify');
    assert.equal(metadata.scripts['contracts:draft'],'anseronui prove --draft');
    assert.equal(metadata.scripts['contracts:write'],'anseronui prove --write-contracts');
    assert.match(readFileSync(join(app, 'AGENTS.md'),'utf8'),/contracts:write/);
    const workflow = readFileSync(join(app,'.github/workflows/business.yml'),'utf8');
    assert.match(workflow,/github.event.pull_request.base.sha/);
    assert.match(workflow,/prove:ci -- --baseline/);
    assert.equal(JSON.parse(readFileSync(join(app,'business.contracts.json'))).minimumCoverage,100);
    assert.equal(metadata.scripts.ios, 'anseronui run ios');
    assert.equal(metadata.scripts.harmony, 'anseronui run harmony');
    assert.equal(metadata.scripts.devtools, 'anseronui devtools');
    assert.ok(existsSync(join(app, 'platforms/harmony/entry/src/main/ets/entryability/EntryAbility.ets')));
    assert.ok(existsSync(join(app, 'platforms/harmony/entry/src/main/ets/workability/WorkAbility.ets')));
    assert.ok(existsSync(join(app, '.gitignore')));
    assert.match(readFileSync(join(app, 'src/pages/home.tsx'), 'utf8'), /from "anseronui\/ui"/);
    const sdk = join(directory, 'package/dist/sdk');
    // Exercise setup's file reads against the actual npm archive: npm can
    // strip metadata that was present in dist/sdk before packing.
    const { sdkFiles, sdkFingerprint, copySDK } = await import(pathToFileURL(join(sdk, 'scripts/sdk-files.mjs')).href);
    for (const path of sdkFiles(sdk)) {
      assert.ok(existsSync(join(sdk, path)), `Missing SDK input after npm pack: ${path}`);
    }
    assert.match(sdkFingerprint(sdk), /^[a-f0-9]{64}$/);
    const stagedSDK = join(directory, 'staged-sdk');
    copySDK(sdk, stagedSDK);
    assert.equal(sdkFingerprint(stagedSDK), sdkFingerprint(sdk));
    assert.doesNotMatch(readFileSync(join(sdk, 'scripts/prepare-compiler.mjs'), 'utf8'), /run\('git'|spawnSync\('git'/);
    assert.doesNotMatch(readFileSync(join(sdk, 'packages/render-web/src/reference-host.ts'), 'utf8'), /["']@anseronui\//);
    run(process.execPath, [join(sdk, 'scripts/anseronui.mjs'), 'check', '--config-only'], app);
    // Build the published schema-2 Web host offline using its actual package
    // exports and template. No scriptc compiler or Wasm artifact is needed.
    for (const dependency of ['vite', 'tsx', 'typescript', 'ts2lean', 'json5', 'yaml', '@types', 'pnpm', 'scriptc']) symlinkSync(join(root, 'node_modules', dependency), join(directory, 'package/node_modules', dependency), 'dir');
    // Exercise the shipped lowerer and runtime alias with only TS7 on its compiler path.
    const lowered = run(process.execPath, ['--import', 'tsx', '--input-type=module', '-e',
      'import { lowerTSX } from "./packages/ui-compiler/src/index.ts"; console.log(lowerTSX("const page = <View/>").source)'], sdk);
    assert.match(lowered, /from "@anseronui\/ui\/jsx-runtime"/);
    assert.match(lowered, /__anseronuiJSX\(View/);
    mkdirSync(join(app, 'node_modules'), { recursive: true });
    symlinkSync(join(directory, 'package'), join(app, 'node_modules/anseronui'), 'dir');
    symlinkSync(join(root, 'node_modules/vite'), join(app, 'node_modules/vite'), 'dir');
    for (const cmd of [['check'], ['describe','TextInput'], ['simulate','flows/home.flow.yaml'], ['verify']]) {
      assert.equal(JSON.parse(run(process.execPath,[join(sdk,'scripts/anseronui.mjs'),...cmd,'--json'],app)).ok,true);
    }
    const unavailable=spawnSync(process.execPath,[join(sdk,'scripts/anseronui.mjs'),'prove','--json'],{
      cwd:app,env:{...process.env,PATH:join(directory,'empty-bin')},encoding:'utf8'
    });
    assert.equal(unavailable.status,2,unavailable.stdout+unavailable.stderr);
    const missing=JSON.parse(unavailable.stdout);
    assert(!missing.ok && missing.diagnostics.some(d=>d.code==='LEAN_UNAVAILABLE'));
    assert(missing.proofs.length && missing.proofs.every(p=>p.status==='unavailable'));
    if (existsSync(join(root,'.verification/lean/bin/lean')) || process.env.ANSERONUI_TEST_LEAN) {
      const env = {...process.env,PATH:join(root,'.verification/lean/bin')+':'+process.env.PATH};
      const {proofs,framework,extensions}=JSON.parse(run(process.execPath,[join(sdk,'scripts/anseronui.mjs'),'prove','--framework','--json'],app,env));
      assert.equal(framework.status,'verified');
      assert(extensions.every(x => x.backend === 'defineRules' && x.provider === 'ts2lean' && x.providerVersion === manifest.dependencies.ts2lean));
      assert(extensions.some(x => x.id === 'anseronui.framework' && x.theorems === framework.theorems && x.status === 'verified'));
      assert.equal(proofs.filter(p=>p.kind==='tsx'&&p.status==='verified').length,8);
      assert(proofs.some(p=>p.name==='increment'&&p.status==='verified'&&p.ts2lean?.version===manifest.dependencies.ts2lean));
      cpSync(join(root,'scripts/testing/fixtures/business'),join(app,'business'),{recursive:true});
      const memory = JSON.parse(run(process.execPath,[join(sdk,'scripts/anseronui.mjs'),'prove','--memory','--strict','--file','business/resources.ts','--json'],app,env));
      assert(memory.coverage.resources.complete && memory.coverage.resources.checked === 6);
      const owned = JSON.parse(run(process.execPath,[join(sdk,'scripts/anseronui.mjs'),'prove','--memory','--strict','--file','business/ownership.ts','--json'],app,env));
      assert.equal(owned.coverage.resources.verified,9);
      assert.equal(framework.nativeResources.contracts.length,11);
      const demo = JSON.parse(run(process.execPath,[join(sdk,'scripts/anseronui.mjs'),'prove','--file','business/orders.tsx','--json'],app,env));
      assert.equal(demo.proofs.filter(p=>p.kind==='property'&&p.status==='verified'&&p.engine==='ts2lean@'+manifest.dependencies.ts2lean).length,14);
      assert(demo.proofs.some(p=>p.model==='page'&&p.events.includes('add.onClick')));
      assert(demo.coverage.business.uncontractedDeclarations.some(p=>p.name==='subtotal'));
    }
    run(process.execPath, [join(sdk, 'scripts/web-app.mjs'), 'build', join(app, 'web/vite.config.ts'), app, join(app, 'anseronui.config.json')], app);
    const webAssets = join(app, 'dist/web/assets');
    const webCode = readdirSync(webAssets).filter(name => name.endsWith('.js')).map(name => readFileSync(join(webAssets, name), 'utf8')).join('\n');
    assert.match(webCode, /详情页/);
    assert.doesNotMatch(webCode, /WebAssembly\.instantiate|core\.wasm|framework\.wasm/);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
