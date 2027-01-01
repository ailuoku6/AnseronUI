import { createHash } from 'node:crypto';
import { copyFileSync, readdirSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const templates = fileURLToPath(new URL('./templates/app/', import.meta.url));
const generator = 'scripts/generate-ios-project.py';
const iosEntry = 'platforms/ios/App.swift';
// SHA-256 of the 0.3.1 templates before substitution. The render module was
// generated directly, so its digest covers the npm app's final build.gradle.
// Never infer ownership from the version, a comment or a cached SDK.
const legacy = {
  [generator]: 'b84fd8d5d3e26c52c2f7acdf829e812ae8fffc4234b64de5ab38f4bfe8699daf',
  'scripts/check-ios-core.mjs': 'cc6db49ae461225eed726cc9b9080e08db1c707b805d6fe575f177a9925202a3',
  [iosEntry]: '8f13df8a7fbbbe28393a51dbe395cdefecdbe5abf386025ef6b382852c9a854b',
  'platforms/android/app/build.gradle': 'a283d45fc226987bd1e2a9b88b7459b6f2c6fc18b0aa886de9dc6ec96de01e3f',
  'platforms/android/app/src/main/java/MainActivity.kt': 'c028e8c85c65690e1a4aef10e56089b8a91567e91c6b67fd621709202ac0844f',
  'platforms/android/render/build.gradle': '683a7b7942e9d78c9e36c49a6aaad3744dd75caaae7b4627f3792b86d62b3f38',
  'platforms/macos/App.swift': 'f72a3633784e383b363dc73e22e9898fd9eaf739dd05aea85628f87e9b196660',
  'web/main.ts': '88c3efd088f331052a12db1508180516a9f859a5c0f8a36c218bb4d5f120fe68',
};

export function renderAppTemplate(source, config) {
  const values = { __APP_NAME__: config.app.name, __APPLICATION_ID__: config.app.applicationId, __BUILD_ID__: config.buildId };
  const text = source.replace(/__APP_NAME__|__APPLICATION_ID__|__BUILD_ID__/g, token => values[token]);
  return config.schemaVersion === 2 ? text.replaceAll('@anseronui/', 'anseronui/') : text;
}

function matchesLegacy(path, text, config) {
  // Reverse only template slots. Require an exact round trip as well as the
  // known digest, including whitespace and any generated Android icon hook.
  const hook = "\n// AnseronUI app icon integration\ndef appIconConfig = rootProject.file('../../.anseronui/icons/android.gradle')\nif (appIconConfig.exists()) apply from: appIconConfig\n";
  if (path === 'platforms/android/app/build.gradle' && text.endsWith(hook)) text = text.slice(0, -hook.length);
  const { name, applicationId } = config.app;
  const source = text.replaceAll('"' + config.buildId + '"', '"__BUILD_ID__"')
    .replaceAll("'" + applicationId + "'", "'__APPLICATION_ID__'")
    .replace('package ' + applicationId + '\n', 'package __APPLICATION_ID__\n')
    .replaceAll('NSLog("' + name + ':', 'NSLog("__APP_NAME__:')
    .replaceAll('("' + name + '",', '("__APP_NAME__",')
    .replace('window.title = "' + name + '"', 'window.title = "__APP_NAME__"')
    .replace('"Quit ' + name + '"', '"Quit __APP_NAME__"')
    .replace('"anseronui/render-web"', '"@anseronui/render-web"');
  return renderAppTemplate(source, config) === text && createHash('sha256').update(source).digest('hex') === legacy[path];
}

function inspect(app, path) {
  let current = app;
  for (const part of path.split('/')) {
    current = join(current, part);
    const stat = lstatSync(current, { throwIfNoEntry: false });
    if (!stat) return;
    if (stat.isSymbolicLink()) throw new Error('Refusing to follow a symlink during upgrade: ' + current);
    if (current === join(app, path)) return stat;
    if (!stat.isDirectory()) throw new Error('Expected a directory: ' + current);
  }
}

/** Explicit, one-time migration of copied hosts. setup and build never invoke this. */
export function upgradeHosts(app, config, dryRun) {
  if (config.schemaVersion !== 2 || config.app.framework !== '.anseronui/sdk')
    throw new Error('Host upgrade requires an npm app created with anseronui create.');
  if (!/^[A-Za-z][A-Za-z0-9_-]{0,79}$/.test(config.app.name)) throw new Error('Invalid app name for host templates.');
  const plan = Object.keys(legacy).map(path => {
    const stat = inspect(app, path);
    const next = renderAppTemplate(readFileSync(join(templates, path), 'utf8'), config);
    const before = stat?.isFile() ? readFileSync(join(app, path), 'utf8') : undefined;
    const action = before === next ? 'current' : before !== undefined && matchesLegacy(path, before, config) ? 'update' : 'review';
    return { path, next, before, action, mode: stat?.mode };
  });
  // A custom generator may not include the SDK delegate sources.
  if (plan.find(item => item.path === generator).action === 'review') {
    const entry = plan.find(item => item.path === iosEntry);
    if (entry.action === 'update') entry.action = 'review';
  }
  const changes = plan.filter(item => item.action !== 'current');
  let directory;
  if (!dryRun && changes.length) {
    inspect(app, '.anseronui');
    mkdirSync(join(app, '.anseronui'), { recursive: true });
    directory = mkdtempSync(join(app, '.anseronui/upgrade-'));
    for (const { path, next, before, action, mode } of changes) {
      const file = join(directory, action === 'review' ? 'suggested' : 'original', path);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, action === 'review' ? next : before);
      if (action !== 'update') continue;
      const target = join(app, path);
      if (!inspect(app, path)?.isFile() || readFileSync(target, 'utf8') !== before) throw new Error('File changed during upgrade: ' + path);
      writeFileSync(file + '.new', next, { mode });
      renameSync(file + '.new', target);
    }
  }
  return { dryRun, directory, files: plan.map(({ path, action }) => ({ path, action })) };
}

// The staged renderer is disposable, but some apps patched it before moving
// custom code to their own host. Save those sources outside the SDK on refresh.
function nativeSources(sdk) {
  const files = [];
  function visit(path) {
    const stat = inspect(sdk, path);
    if (!stat) return;
    if (stat.isDirectory()) {
      for (const name of readdirSync(join(sdk, path)).sort()) {
        if (['build', '.build', 'jniLibs', 'node_modules', '.gradle'].includes(name)) continue;
        visit(path + '/' + name);
      }
    } else if (stat.isFile()) files.push(path);
  }
  for (const folder of ['packages/render-android/src', 'packages/render-ios/Sources', 'packages/render-macos/Sources',
    'packages/render-harmony/src', 'packages/core/native', 'packages/devtools/native', 'scripts/hosts']) visit(folder);
  const hash = createHash('sha256');
  for (const path of files) hash.update(path).update('\0').update(createHash('sha256').update(readFileSync(join(sdk, path))).digest());
  return { files, fingerprint: hash.digest('hex') };
}

export function recordNativeSources(sdk) {
  writeFileSync(join(sdk, '.native-fingerprint'), nativeSources(sdk).fingerprint);
}

export function backupNativeSources(sdk) {
  const { files, fingerprint } = nativeSources(sdk);
  const stamp = '.native-fingerprint';
  if (!files.length || (inspect(sdk, stamp) && readFileSync(join(sdk, stamp), 'utf8') === fingerprint)) return;
  const backup = mkdtempSync(join(dirname(sdk), 'native-backup-'));
  for (const path of files) {
    mkdirSync(dirname(join(backup, path)), { recursive: true });
    copyFileSync(join(sdk, path), join(backup, path));
  }
  return backup;
}
