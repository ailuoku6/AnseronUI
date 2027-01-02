import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, symlinkSync, existsSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { discoverNativePlugins, generateNativePlugins, pluginBuildConfig } from './native-plugins.mjs';
import { coreFingerprint } from './core-inputs.mjs';
import { createStandalone, setupStandalone } from './standalone-app.mjs';
const root = resolve('.');
function write(file, text) { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, typeof text === 'string' ? text : JSON.stringify(text, null, 2)); }
function fixture() {
  const app = realpathSync(mkdtempSync(join(tmpdir(), 'anseronui plugins ')));
  const config = { app: { framework: root }, sourceDirs: [], pages: [] };
  write(join(app, 'anseronui.config.json'), config);
  write(join(app, 'package.json'), { dependencies: { '@test/device': '1.0.0' } });
  const plugin = join(app, 'node_modules/@test/device');
  const manifest = {
    name: '@test/device', version: '1.0.0', exports: './src/index.ts',
    anseronui: { schemaVersion: 1, typescript: 'src/index.ts',
      ios: { sources: ['ios'], factory: 'DevicePlugin', frameworks: ['UIKit'], infoPlist: { NSCameraUsageDescription: 'Scan a code' } },
      android: { sources: ['android'], factory: 'example.DevicePlugin', dependencies: ['androidx.core:core-ktx:1.15.0'], permissions: ['android.permission.CAMERA'] },
      web: { entry: 'web/index.ts' },
    },
  };
  write(join(plugin, 'package.json'), manifest);
  write(join(plugin, 'src/index.ts'), `import { useServices } from 'anseronui/ui';\nexport function useDevice() { return useServices(); }\n`);
  write(join(plugin, 'ios/DevicePlugin.swift'), `import UIKit\n@MainActor enum DevicePlugin {\n static func createExtensions() -> IOSPlatformExtensions {\n  IOSPlatformExtensions(modules: ["device": { _, _, complete in complete(.success("iOS")); return nil }])\n }\n}\n`);
  write(join(plugin, 'android/DevicePlugin.kt'), `package example\nimport android.content.Context\nimport org.anseronui.render.*\nobject DevicePlugin { fun createExtensions(context: Context) = AndroidPlatformExtensions() }\n`);
  write(join(plugin, 'web/index.ts'), 'export function createExtensions() { return {modules: {device() {return "web";}}}; }');
  return { app, plugin, manifest, config, cleanup: () => rmSync(app, { recursive: true, force: true }) };
}

test('discovers scoped/export-restricted and transitive packages once, ignores dev deps, detects missing production packages', () => {
  const f = fixture();
  try {
    write(join(f.app, 'package.json'), { dependencies: { wrapper: '1' }, devDependencies: { absent: '1' }, optionalDependencies: { 'absent-optional': '1' } });
    write(join(f.app, 'node_modules/wrapper/package.json'), { name: 'wrapper', dependencies: { '@test/device': '1' } });
    assert.deepEqual(discoverNativePlugins(f.app).map(plugin => plugin.name), ['@test/device']);
    write(join(f.app, 'package.json'), { dependencies: { absent: '1' } });
    assert.throws(() => discoverNativePlugins(f.app), /missing dependency absent/);
  } finally { f.cleanup(); }
});

test('generates platform factories, sources, permissions, dependencies and removes uninstalled plugins', () => {
  const f = fixture();
  try {
    const plugins = discoverNativePlugins(f.app);
    const directory = generateNativePlugins(f.app, plugins, 'ios-device');
    assert.match(readFileSync(join(directory, 'GeneratedPlugins.swift'), 'utf8'), /DevicePlugin.createExtensions/);
    assert.match(readFileSync(join(directory, 'GeneratedPlugins.kt'), 'utf8'), /example.DevicePlugin.createExtensions\(context\)/);
    const android = JSON.parse(readFileSync(join(directory, 'android.json')));
    assert.deepEqual(android.permissions, ['android.permission.CAMERA']);
    assert.deepEqual(android.dependencies, ['androidx.core:core-ktx:1.15.0']);
    assert.match(readFileSync(join(directory, 'web.ts'), 'utf8'), /createExtensions as plugin0/);
    const config = pluginBuildConfig(f.config, root, plugins);
    assert.equal(config.npmPlugins[0].name, '@test/device');
    assert.equal(resolve(root, config.npmPlugins[0].entry), join(f.plugin, 'src/index.ts'));
    generateNativePlugins(f.app, []);
    assert.doesNotMatch(readFileSync(join(directory, 'GeneratedPlugins.swift'), 'utf8'), /DevicePlugin/);
    assert.deepEqual(JSON.parse(readFileSync(join(directory, 'android.json'))).sources, []);
  } finally { f.cleanup(); }
});

test('rejects invalid schemas, missing sources, escaping paths and unsupported targets before generating', () => {
  const f = fixture();
  try {
    for (const mutate of [
      spec => { spec.schemaVersion = 4; },
      spec => { spec.schemaVersion = 1.5; },
      spec => { spec.ios.factory = 'Bad();'; },
      spec => { delete spec.ios.factory; },
      spec => { spec.android.permissions = ['camera"/>']; },
      spec => { spec.ios.sources = ['missing']; },
      spec => { spec.typescript = '../../outside.ts'; },
      spec => { spec.unknown = true; },
    ]) {
      const manifest = structuredClone(f.manifest); mutate(manifest.anseronui);
      write(join(f.plugin, 'package.json'), manifest);
      assert.throws(() => discoverNativePlugins(f.app));
    }
    write(join(f.plugin, 'package.json'), f.manifest);
    const plugins = discoverNativePlugins(f.app); delete plugins[0].web;
    assert.throws(() => generateNativePlugins(f.app, plugins, 'web'), /does not support web/);
    assert.equal(existsSync(join(f.app, '.anseronui/plugins')), false);
    symlinkSync(root, join(f.plugin, 'external'));
    f.manifest.anseronui.ios.sources = ['external'];
    write(join(f.plugin, 'package.json'), f.manifest);
    assert.throws(() => discoverNativePlugins(f.app), /escapes package/);
  } finally { f.cleanup(); }
});

test('schema 3 validates and stages HarmonyOS native sources and permissions', () => {
  const f = fixture();
  try {
    write(join(f.plugin, 'harmony/DevicePlugin.cpp'), '#include "extensions.h"\n');
    const manifest = structuredClone(f.manifest);
    manifest.anseronui.schemaVersion = 3;
    manifest.anseronui.harmony = { sources: ['harmony'], permissions: ['ohos.permission.CAMERA'] };
    write(join(f.plugin, 'package.json'), manifest);
    const plugins = discoverNativePlugins(f.app);
    assert.deepEqual(plugins[0].harmony.sources, [join(f.plugin, 'harmony/DevicePlugin.cpp')]);
    assert.deepEqual(plugins[0].harmony.permissions, ['ohos.permission.CAMERA']);
    const generated = generateNativePlugins(f.app, plugins, 'harmony');
    assert.deepEqual(JSON.parse(readFileSync(join(generated, 'harmony.json'))), {
      sources: [join(f.plugin, 'harmony/DevicePlugin.cpp')], permissions: ['ohos.permission.CAMERA'],
    });
    delete manifest.anseronui.harmony;
    delete manifest.anseronui.ios;
    delete manifest.anseronui.android;
    delete manifest.anseronui.web;
    write(join(f.plugin, 'package.json'), manifest);
    assert.throws(() => discoverNativePlugins(f.app), /at least one platform/);
  } finally { f.cleanup(); }
});

test('iOS descriptions conflict explicitly; app descriptions override defaults without changing source plist', () => {
  const f = fixture();
  try {
    const plugins = discoverNativePlugins(f.app);
    assert.throws(() => generateNativePlugins(f.app, [...plugins, {ios: {infoPlist: {NSCameraUsageDescription: 'Other'}}}]), /conflicting/);
    generateNativePlugins(f.app, plugins);
    mkdirSync(join(f.app, 'platforms/ios'), {recursive:true});
    write(join(f.app, 'platforms/ios/Info.plist'), '<?xml version="1.0"?><plist version="1.0"><dict><key>NSCameraUsageDescription</key><string>App camera</string></dict></plist>');
    // Use the same generator shipped in npm apps.
    const script = join(f.app, 'scripts/generate-ios-project.py');
    write(script, readFileSync('scripts/templates/app/scripts/generate-ios-project.py', 'utf8'));
    f.config.app.applicationId = 'com.test.app'; write(join(f.app, 'anseronui.config.json'), f.config);
    const customProject = join(f.app, 'platforms/ios/App.xcodeproj/project.pbxproj');
    write(customProject, 'custom target');
    write(join(f.app, 'platforms/ios/Custom.swift'), 'import UIKit');
    const result = spawnSync('python3', [script], {encoding:'utf8'});
    assert.equal(result.status, 0, result.stderr);
    const project = readFileSync(join(f.app, '.anseronui/ios/App.xcodeproj/project.pbxproj'), 'utf8');
    assert.match(project, /DevicePlugin.swift/);
    assert.match(project, /AnseronUIAppDelegate.swift/);
    assert.match(project, /Custom.swift/);
    assert.equal(readFileSync(customProject, 'utf8'), 'custom target');
    assert.match(readFileSync(join(f.app, '.anseronui/plugins/Info.plist'), 'utf8'), /App camera/);
    assert.doesNotMatch(readFileSync(join(f.app, 'platforms/ios/Info.plist'), 'utf8'), /Scan a code/);
  } finally { f.cleanup(); }
});

test('UI-only npm packages compile TSX without requiring a native adapter on any target', () => {
  const f = fixture();
  try {
    const pkg = { ...f.manifest, anseronui: { schemaVersion: 3, kind: 'ui', typescript: 'src/index.ts' } };
    write(join(f.plugin, 'package.json'), pkg);
    const plugins = discoverNativePlugins(f.app);
    assert.equal(plugins[0].kind, 'ui');
    assert.equal(pluginBuildConfig(f.config, root, plugins).npmPlugins[0].name, pkg.name);
    for (const target of ['ios', 'ios-device', 'android', 'macos', 'web', 'harmony']) {
      const dir = generateNativePlugins(f.app, plugins, target);
      for (const file of ['ios', 'macos', 'android', 'harmony'])
        assert.deepEqual(JSON.parse(readFileSync(join(dir, file + '.json'))).sources, []);
      assert.doesNotMatch(readFileSync(join(dir, 'web.ts'), 'utf8'), /plugin0/);
    }
    pkg.anseronui.android = f.manifest.anseronui.android;
    write(join(f.plugin, 'package.json'), pkg);
    assert.throws(() => discoverNativePlugins(f.app), /unknown field android/);
  } finally { f.cleanup(); }
});

test('local standalone setup stages npm TS and UI imports and changes invalidate Core fingerprints', () => {
  const f = fixture();
  try {
    const app = join(f.app, 'App');
    createStandalone(app, {name:'PluginApp', localFramework:true});
    write(join(app, 'package.json'), {dependencies:{'@test/device':'1', '@test/screens':'1'}});
    const screens = join(f.app, 'node_modules/@test/screens');
    write(join(screens, 'package.json'), { name:'@test/screens', exports:'./src/index.ts',
      anseronui:{schemaVersion:3, kind:'ui', typescript:'src/index.ts'} });
    write(join(screens,'src/index.ts'), "export { Screen } from './Screen.js';");
    write(join(screens,'src/Screen.tsx'), "import { Text } from 'anseronui/ui'; export function Screen() {return <Text>From npm</Text>}");
    write(join(app,'src/pages/details.tsx'), "import { definePage } from '@anseronui/ui'; import { Screen } from '@test/screens'; export const detailsPage = definePage('details', Screen);");
    const ctx = setupStandalone(join(app, 'anseronui.config.json'));
    const config = JSON.parse(readFileSync(ctx.file));
    assert.equal(config.npmPlugins[0].name, '@test/device');
    const page = join(app, 'src/pages/home.tsx');
    write(page, `import { Text, definePage } from '@anseronui/ui';\nimport { useDevice } from '@test/device';\nfunction Home() { useDevice(); return <Text>Test</Text>; }\nexport const homePage = definePage('home', Home);\n`);
    const typecheck = spawnSync(process.execPath, ['scripts/anseronui.mjs', 'typecheck', '--config', join(app, 'anseronui.config.json')], {cwd:root, encoding:'utf8'});
    assert.equal(typecheck.status, 0, typecheck.stderr + typecheck.stdout);
    const before = coreFingerprint(root, ctx.file);
    write(join(f.plugin, 'src/index.ts'), readFileSync(join(f.plugin, 'src/index.ts'), 'utf8') + '\n// upgraded plugin\n');
    assert.notEqual(coreFingerprint(root, ctx.file), before);
    const result = spawnSync(process.execPath, ['--import','tsx','scripts/stage-core.mjs', ctx.file, 'business'], {cwd:root, encoding:'utf8'});
    assert.equal(result.status, 0, result.stderr);
    const stage = result.stdout.trim();
    const entry = readFileSync(join(stage, 'entry.ts'), 'utf8');
    const details = join(stage, entry.match(/from '\.\/(.*details.js)'/)[1].replace(/\.js$/, '.ts'));
    const screenPath = readFileSync(details,'utf8').match(/import \{ Screen \} from ['"]([^'"]+)/)[1];
    assert.match(readFileSync(resolve(dirname(details), dirname(screenPath), 'Screen.ts'), 'utf8'), /__anseronuiJSX\(Text/);
    const homePath = entry.match(/from '\.\/(.*home.js)'/)[1].replace(/\.js$/, '.ts');
    const home = readFileSync(join(stage, homePath), 'utf8');
    assert.doesNotMatch(home, /from ['"]@test\/device/);
    const importPath = home.match(/import \{ useDevice \} from ['"]([^'"]+)/)[1];
    assert.match(readFileSync(resolve(dirname(join(stage, homePath)), importPath.replace(/\.js$/, '.ts')), 'utf8'), /function useDevice/);
  } finally { f.cleanup(); }
});

test('packed examples install together with the current SDK version and register their platform implementations', () => {
  const app = realpathSync(mkdtempSync(join(tmpdir(), 'anseronui packed plugin ')));
  try {
    const cache = join(app, 'cache');
    // Only the SDK identity is needed for npm peer resolution. The consumer
    // suite builds and runs the switch against the complete SDK archive.
    const { name, version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    const examples = ['native-plugin', 'native-switch', 'ui-package'].map(dir => join(root, 'examples', dir));
    const archives = examples.map(cwd => {
      const pack = spawnSync('npm', ['pack', '--json', '--ignore-scripts', '--cache', cache, '--pack-destination', app], {cwd, encoding:'utf8'});
      assert.equal(pack.status, 0, pack.stderr);
      return JSON.parse(pack.stdout)[0];
    });
    const metadata = archives.find(pkg => pkg.name === '@anseronui/example-device');
    for (const file of ['macos/DevicePlugin.swift', 'src/index.ts', 'src/ui.tsx', 'src/device.ts', 'ios/DevicePlugin.swift', 'android/DevicePlugin.kt', 'web/index.ts']) assert.ok(metadata.files.some(entry => entry.path === file), file);
    // Reuse unchanged example archives across releases. Each npm install gets
    // a fresh lockfile and an isolated SDK stub, including the negative case.
    function installWith(sdkVersion, cwd) {
      write(join(cwd, 'package.json'), { name: 'plugin-consumer', private: true });
      write(join(cwd, 'sdk/package.json'), { name, version: sdkVersion });
      return spawnSync('npm', [
        'install', './sdk', ...archives.map(pkg => join(app, pkg.filename)), '--install-links',
        '--offline', '--ignore-scripts', '--no-legacy-peer-deps', '--strict-peer-deps',
        '--no-audit', '--no-fund', '--cache', cache,
      ], {cwd, encoding:'utf8'});
    }
    const [major, minor] = version.split('.').map(Number);
    for (const next of [`${major}.${minor + 1}.0`, `${major + 1}.0.0`]) {
      const result = installWith(next, join(app, next));
      assert.equal(result.status, 0, result.stderr);
    }
    const old = installWith('0.3.1', join(app, 'old'));
    assert.notEqual(old.status, 0);
    assert.match(old.stderr, /ERESOLVE/);
    write(join(app, 'anseronui.config.json'), {schemaVersion:2});
    const install = installWith(version, app);
    assert.equal(install.status, 0, install.stderr);
    const plugins = discoverNativePlugins(app);
    assert.deepEqual(plugins.map(plugin => plugin.name), ['@anseronui/example-device', '@anseronui/example-switch', '@anseronui/example-ui']);
    for (const plugin of plugins) {
      const pkg = JSON.parse(readFileSync(join(plugin.root, 'package.json'), 'utf8'));
      assert.ok(pkg.peerDependencies?.anseronui, `${plugin.name} must declare its supported SDK range`);
    }
    for (const target of ['ios', 'android', 'web', 'macos']) generateNativePlugins(app, plugins, target);
    const generated = file => readFileSync(join(app, '.anseronui/plugins', file), 'utf8');
    for (const file of ['GeneratedMacOSPlugins.swift', 'GeneratedPlugins.swift']) {
      assert.match(generated(file), /let builtIns = Set\(result.components.keys\)/);
      assert.match(generated(file), /where !builtIns.contains\(name\).*?result.components\[name\] == nil/s);
    }
    assert.match(generated('GeneratedPlugins.kt'), /if \(name in builtIns\) continue\s+require\(name !in components\)/);
    if (process.platform === 'darwin') {
      // Execute both generated merges against factories with implicit built-ins,
      // including a second plugin which contributes its own custom component.
      for (const [platform, type, file] of [['ios','IOS','GeneratedPlugins.swift'], ['macos','MacOS','GeneratedMacOSPlugins.swift']]) {
        generateNativePlugins(app, plugins, platform);
        const probe = join(app, 'probe.swift');
        write(probe, generated(file) + `
@MainActor final class ${type}PlatformExtensions {
    var components = ["AnseronUI.Canvas": 1, "AnseronUI.DateTimePicker": 1]
    var modules = [String:Int]()
    var subscriptions = [String:Int]()
}
@MainActor enum ${plugins[0][platform].factory} {
    static func createExtensions() -> ${type}PlatformExtensions {
        let value = ${type}PlatformExtensions()
        value.modules["device"] = 1
        return value
    }
}
@MainActor enum ${plugins[1][platform].factory} {
    static func createExtensions() -> ${type}PlatformExtensions {
        let value = ${type}PlatformExtensions()
        value.components["custom"] = 2
        return value
    }
}
let result = AnseronUIPlugins.makeExtensions()
precondition(result.components.count == 3 && result.components["custom"] == 2 && result.modules["device"] == 1)
`);
        const run = spawnSync('xcrun',['swift','-swift-version','6','-module-cache-path',join(app,'modules'),probe],{encoding:'utf8'});
        assert.equal(run.status, 0, run.stderr);
      }
    }
  } finally { rmSync(app, {recursive:true, force:true}); }
});

test('generated Web registry runs adapters and rejects duplicate or reserved registrations', () => {
  const f = fixture();
  try {
    const plugins = discoverNativePlugins(f.app);
    const directory = generateNativePlugins(f.app, plugins);
    const script = `import {createPluginExtensions} from ${JSON.stringify(join(directory,'web.ts'))}; const extensions = createPluginExtensions(); console.log(extensions.modules.device('info', null, new AbortController().signal));`;
    const run = () => spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], {cwd:root, encoding:'utf8'});
    assert.equal(run().stdout.trim(), 'web');
    generateNativePlugins(f.app, [...plugins, ...plugins]);
    const duplicate = run(); assert.notEqual(duplicate.status, 0); assert.match(duplicate.stderr, /Duplicate or reserved native module: device/);
    write(join(f.plugin, 'web/index.ts'), 'export function createExtensions() { return { modules: {http() {return null;}}}; }');
    generateNativePlugins(f.app, plugins);
    const reserved = run(); assert.notEqual(reserved.status, 0); assert.match(reserved.stderr, /Duplicate or reserved native module: http/);
    write(join(f.plugin, 'web/index.ts'), "export function createExtensions() { return { modules: {device(){return 'web'}}, subscriptions: {'demo.tick': emit => {emit({value:42});return ()=>{};}}}; }");
    generateNativePlugins(f.app, plugins);
    const subscriptionScript = `import {createPluginExtensions} from ${JSON.stringify(join(directory,'web.ts'))};createPluginExtensions().subscriptions['demo.tick'](result=>console.log(result.value));`;
    const subscription = spawnSync(process.execPath, ['--import','tsx','--input-type=module','-e',subscriptionScript], {cwd:root,encoding:'utf8'});
    assert.equal(subscription.status, 0, subscription.stderr); assert.equal(subscription.stdout.trim(), '42');
    write(join(f.plugin, 'web/index.ts'), "export function createExtensions() { return { subscriptions: {'demo.tick': () => ()=>{}}}; }");
    generateNativePlugins(f.app, [...plugins, ...plugins]);
    const duplicateSource = run(); assert.notEqual(duplicateSource.status, 0); assert.match(duplicateSource.stderr, /Duplicate native subscription: demo.tick/);

  } finally { f.cleanup(); }
});

test('schema 2 explicitly registers AppKit plugins while schema 1 keeps its original boundary', () => {
  const f = fixture();
  try {
    write(join(f.plugin,'macos/DevicePlugin.swift'), 'import AppKit\n@MainActor enum MacDevicePlugin { static func createExtensions() -> MacOSPlatformExtensions { MacOSPlatformExtensions() } }');
    f.manifest.anseronui.macos = { sources:['macos'], factory:'MacDevicePlugin', frameworks:['AppKit'], infoPlist:{NSCameraUsageDescription:'Mac camera'} };
    write(join(f.plugin,'package.json'),f.manifest);
    assert.throws(() => discoverNativePlugins(f.app), /unknown field macos/);
    f.manifest.anseronui.schemaVersion = 2;
    write(join(f.plugin,'package.json'),f.manifest);
    const plugins = discoverNativePlugins(f.app);
    const directory = generateNativePlugins(f.app,plugins,'macos');
    assert.match(readFileSync(join(directory,'GeneratedMacOSPlugins.swift'),'utf8'),/MacDevicePlugin.createExtensions/);
    assert.match(readFileSync(join(directory,'GeneratedMacOSPlugins.swift'),'utf8'),/MacOSPlatformExtensions/);
    const config = JSON.parse(readFileSync(join(directory,'macos.json'),'utf8'));
    assert.deepEqual(config.frameworks,['AppKit']);
    assert.equal(config.infoPlist.NSCameraUsageDescription,'Mac camera');
    assert.equal(config.sources[0],join(f.plugin,'macos/DevicePlugin.swift'));
    delete plugins[0].macos;
    assert.throws(() => generateNativePlugins(f.app,plugins,'macos'),/does not support macos/);
    generateNativePlugins(f.app,[],'macos');
    assert.doesNotMatch(readFileSync(join(directory,'GeneratedMacOSPlugins.swift'),'utf8'),/MacDevicePlugin/);
  } finally { f.cleanup(); }
});
