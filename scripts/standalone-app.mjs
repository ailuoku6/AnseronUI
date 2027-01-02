import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync, copyFileSync, chmodSync, symlinkSync, realpathSync, rmSync, openSync, closeSync } from 'node:fs';
import { dirname, relative, resolve, join, sep, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { copySDK, sdkFingerprint, toolchainHost, sdkAliases } from './sdk-files.mjs';
import { renderAppTemplate, upgradeHosts, backupNativeSources, recordNativeSources } from './host-upgrade.mjs';
import { androidABI } from './android-abi.mjs';
import { buildHarmony, runHarmony } from './harmony-app.mjs';
import { buildMacOS, requireMacOS, validateMacOSBuild } from './macos-app.mjs';
import { buildLinux, runLinux } from './linux-app.mjs';
import { buildWindows, runWindows } from './windows-app.mjs';
import { discoverNativePlugins, generateNativePlugins, pluginBuildConfig } from './native-plugins.mjs';
import { validateIconConfig, generateAppIcons, integrateIOSIcons } from './app-icons.mjs';

const framework = fileURLToPath(new URL('../', import.meta.url));
const templates = fileURLToPath(new URL('./templates/app/', import.meta.url));
const posix = value => value.split(sep).join('/');
const json = path => JSON.parse(readFileSync(path, 'utf8'));
function run(command, args, options = {}) {
  const result = spawnSync(command, args, { cwd: framework, stdio: 'inherit', ...options });
  if (result.error) throw new Error(`${command}: ${result.error.message}`);
  if (result.status !== 0) {
    if (result.stderr) process.stderr.write(result.stderr);
    if (result.stdout) process.stderr.write(result.stdout);
    throw new Error(`${command} failed (${result.signal ?? result.status})`);
  }
  return result.stdout?.trim();
}
const output = (command, args, options = {}) => run(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...options });
function write(path, text) { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); }
function tree(path) {
  return readdirSync(path, { withFileTypes: true }).flatMap(item => item.isDirectory() ? tree(join(path, item.name)) : [join(path, item.name)]);
}
function appContext(configPath) {
  const file = realpathSync(resolve(configPath));
  const config = json(file);
  if (!config.app) throw new Error('This command requires an independent app created with anseronui create.');
  const app = dirname(file);
  if (config.schemaVersion !== 2 && realpathSync(resolve(app, config.app.framework)) !== realpathSync(framework)) throw new Error('App points to a different framework. Use its configured framework CLI.');
  if (!/^[a-z][a-z0-9_-]{0,123}$/.test(config.buildId)) throw new Error('Invalid buildId');
  if (!/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/.test(config.app.applicationId)) throw new Error('Invalid applicationId');
  validateIconConfig(app, config);
  return { app, config, file };
}

export function createStandalone(targetPath, { name, applicationId, force = false, localFramework = false, packageSpec } = {}) {
  const requestedTarget = resolve(targetPath);
  const displayName = name ?? requestedTarget.split(sep).pop();
  if (!/^[A-Za-z][A-Za-z0-9_-]{0,79}$/.test(displayName)) throw new Error('App name must start with a letter and contain only letters, digits, underscores or hyphens (up to 80 characters).');
  const packageName = displayName.toLowerCase().replaceAll('_', '-');
  const identifier = applicationId ?? `com.${packageName.replaceAll('-', '')}.app`;
  if (!/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/.test(identifier)) throw new Error('Use a lowercase reverse-domain --application-id, e.g. com.example.myapp');
  // Resolve existing parent symlinks before checking for overlap with the framework.
  let ancestor = requestedTarget;
  while (!existsSync(ancestor)) ancestor = dirname(ancestor);
  const physical = resolve(realpathSync(ancestor), relative(ancestor, requestedTarget));
  const target = physical;
  if (physical === realpathSync(framework) || relative(physical, realpathSync(framework)).split(sep)[0] !== '..' && !isAbsolute(relative(physical, realpathSync(framework)))) throw new Error('Target must not contain the framework itself.');
  if (existsSync(target) && readdirSync(target).length && !force) throw new Error(`Target is not empty: ${target}; use --force only to replace generated template files.`);
  const rel = posix(relative(framework, target));
  const config = {
    ...(!localFramework ? { schemaVersion: 2 } : {}),
    buildId: `${packageName}-app`,
    app: { name: displayName, applicationId: identifier, framework: localFramework ? posix(relative(target, framework)) || '.' : '.anseronui/sdk', icon: {
      default: 'assets/icons/app.png',
      ios: { light: 'assets/icons/app.png', dark: 'assets/icons/app-dark.png', tinted: 'assets/icons/app-tinted.png' },
      android: {
        adaptive: { foreground: 'assets/icons/android-foreground.xml', background: { color: '#3559DC' }, monochrome: 'assets/icons/android-monochrome.xml' },
        night: { legacy: 'assets/icons/app-dark.png', background: { color: '#111D35' } },
      },
    } },
    sourceDirs: [`${rel}/src`],
    pages: ['home', 'details'].map(page => ({ name: page, source: `${rel}/src/pages/${page}.tsx`, export: `${page}Page` })),
    web: { viteConfig: `${rel}/web/vite.config.ts`, publicDir: `${rel}/web/public` },
  };
  if (!localFramework) {
    config.sourceDirs = ['src'];
    config.pages.forEach(page => { page.source = `src/pages/${page.name}.tsx`; });
    config.web = { viteConfig: 'web/vite.config.ts', publicDir: 'web/public' };
  }
  for (const source of tree(templates)) {
    const path = join(target, relative(templates, source).replace(/(^|[/\\])gitignore$/, '$1.gitignore'));
    if (localFramework && source.endsWith(join('.github', 'workflows', 'business.yml'))) continue;
    mkdirSync(dirname(path), { recursive: true });
    if (/\.(jar|png)$/.test(source)) copyFileSync(source, path);
    else writeFileSync(path, renderAppTemplate(readFileSync(source, 'utf8'), config));
  }
  if (localFramework) {
    // npm plugins use the public package name even while developing against a checkout.
    const aliases = { anseronui: resolve(framework, 'packages/ui/src/index.ts') };
    for (const [name, path] of Object.entries(sdkAliases)) {
      // Shared TSX can live outside the app's node_modules resolution scope.
      aliases[name] = aliases[name.replace('@anseronui/', 'anseronui/')] = resolve(framework, path);
    }
    const tsconfigPath = join(target, 'tsconfig.json');
    const tsconfig = json(tsconfigPath);
    tsconfig.compilerOptions.paths = Object.fromEntries(Object.entries(aliases).map(([name, path]) => [name, [path]]));
    write(tsconfigPath, JSON.stringify(tsconfig, null, 2) + '\n');
    const vitePath = join(target, 'web/vite.config.ts');
    // Use exact RegExp aliases so the bare package alias cannot consume its subpaths.
    const viteAliases = Object.entries(aliases).map(([name, path]) => `{ find: new RegExp(${JSON.stringify('^' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$')}), replacement: ${JSON.stringify(path)} }`).join(', ');
    write(vitePath, readFileSync(vitePath, 'utf8').replace('defineConfig({', `defineConfig({ resolve: { alias: [${viteAliases}] },`));
  }
  chmodSync(join(target, 'platforms/android/gradlew'), 0o755);
  write(join(target, 'anseronui.config.json'), JSON.stringify(config, null, 2) + '\n');
  const cli = posix(relative(target, join(framework, 'scripts/anseronui.mjs')));
  const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
  const forward = localFramework ? `node ${quote(cli)}` : 'anseronui';
  const scripts = {
    setup: `${forward} setup`, check: `${forward} check`, typecheck: `${forward} typecheck`,
    'contracts:draft': `${forward} prove --draft`, 'contracts:write': `${forward} prove --write-contracts`,
    'prove:ci': `${forward} prove --ci`, 'prove:certify': `${forward} prove --certify`,
    prove: `${forward} prove`, simulate: `${forward} simulate flows/home.flow.yaml`, verify: `${forward} verify`,
    devtools: `${forward} devtools`,
    'dev:web': `${forward} dev web`,
    ...Object.fromEntries(['web', 'ios', 'ios-device', 'android', 'macos', 'linux', 'windows', 'harmony'].map(platform => [`build:${platform}`, `${forward} build ${platform}`])),
    'build:web:release': `${forward} build web --release`,
    'build:ios:release': `${forward} build ios-device --release`,
    'build:android:release': `${forward} build android --release`,
    'build:macos:release': `${forward} build macos --release`,
    'build:ios:signed': `${forward} build ios-device --signed`,
    'build:android:signed': `${forward} build android --signed`,
    'build:macos:signed': `${forward} build macos --signed`,
    'build:harmony:release': `${forward} build harmony --release`,
    'build:harmony:signed': `${forward} build harmony --signed`,
    harmony: `${forward} run harmony`, 'run:harmony': `${forward} run harmony`,
    ios: `${forward} run ios`, android: `${forward} run android`, macos: `${forward} run macos`, linux: `${forward} run linux`, windows: `${forward} run windows`,
    'run:ios': `${forward} run ios`, 'run:android': `${forward} run android`, 'run:macos': `${forward} run macos`, 'run:linux': `${forward} run linux`, 'run:windows': `${forward} run windows`,
  };
  write(join(target, 'package.json'), JSON.stringify({ name: packageName, version: '0.1.0', private: true, type: 'module', engines: { node: '>=24.0.0' }, scripts, ...(!localFramework ? { dependencies: { anseronui: packageSpec ?? json(join(framework, 'package.json')).version } } : {}) }, null, 2) + '\n');
  write(join(target, 'assets/.gitkeep'), '');
  // Gradle resolves these through its root project; paths work outside the framework too.
  write(join(target, 'platforms/android/settings.gradle'), `pluginManagement { repositories { google(); mavenCentral(); gradlePluginPortal() } }\ndependencyResolutionManagement { repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS); repositories { google(); mavenCentral() } }\nrootProject.name = '${displayName}'\ninclude ':app', ':render'\n`);
  write(join(target, 'README.md'), `# ${displayName}\n\nAnseronUI 跨平台应用，应用标识 \`${identifier}\`。\n\n\`npm install\` → \`npm run setup\` → \`npm run ios\` / \`npm run android\` / \`npm run macos\` / \`npm run linux\` / \`npm run windows\`。\n\nsetup 使用 npm 包内的固定版本编译器源码构建工具链，无需 Git。iOS 需要 macOS、Xcode、模拟器 runtime 和 Python 3。macOS AppKit 需要 Apple Silicon、macOS 15+ 构建主机与 Xcode。Linux 桌面构建需要 x64 Linux、CMake、GTK 4 和 JSON-GLib，glibc 基线为 2.34。Windows 桌面构建使用 WinUI 3，需要 x64 Windows、.NET 8、Windows App SDK 和 Zig，最低系统版本为 Windows 10 2004（19041）。Android 需要 SDK 35、NDK、JDK 17–22 及 arm64-v8a 或 x86_64 设备/模拟器。运行时自动选择设备 ABI；只构建时默认 ARM64，ANSERONUI_ANDROID_ABI=x86_64 可指定 x86_64。x86_64 构建还需要 LLVM 22+，可通过 ANSERONUI_ANDROID_LLVM_CLANG 指定路径。\n\n指定设备：\`npm run ios -- --device <UUID或名称>\`、\`npm run android -- --device <serial>\`，或 \`npm run android -- --avd <AVD名称>\`。\`--no-build\` 复用已有产物，\`--dry-run\` 预览操作。\n\n\`npm run check\` 检查配置、页面类型与 TSX，旧行为可加 --config-only。npm run prove 用 Lean 4.33.1 检查 TSX 降级和 @prove 业务属性，无需设备。加 -- --framework 同时核验 SDK。npm run simulate 执行计数器示例，npm run verify 验证 flows 目录。\`npm run typecheck\` 检查 TSX。\`npm run build:ios\` / \`npm run build:android\` / \`npm run build:macos\` / \`npm run build:linux\` / \`npm run build:windows\` 只构建；\`build:ios-device\` 生成未签名真机产物，需自行配置 Xcode 签名。\n\nWeb：\`npm run build:web\`，然后 \`npm run dev:web\`。Web 使用 JavaScript 运行时；开发服务器会更新 TSX 页面，无需编译 Wasm。\n\n页面位于 \`src/pages\`；页面清单位于 \`anseronui.config.json\`。${localFramework ? '本地源码模式：页面路径相对于框架目录。' : '配置中的页面、源码及 Web 路径相对于本工程，可整体移动工程。npm 依赖固定版本，提交 package-lock.json 以锁定依赖。SDK 与编译器缓存位于 .anseronui/，构建产物位于 .verification/、platforms/android/app/build/ 和 dist/web/。无需框架源码仓库。'}\n\n应用图标：已附带默认图标及浅色／深色／着色、自适应和单色资源，位于 \`assets/icons/\`。替换图片，或在 \`anseronui.config.json\` 的 \`app.icon\` 配置 1024 × 1024 不透明 PNG，或按平台指定 iOS 浅色／深色／着色及 Icon Composer、Android 自适应／单色／night 资源。运行 \`npm run check\` 后重新构建。完整说明见[应用图标文档](node_modules/anseronui/dist/sdk/docs/guides/project/app-icons.md)，本地源码模式可查看框架 \`docs/guides/project/app-icons.md\`。\n\n应用使用共享 TSX 页面。macOS 使用原生 AppKit Renderer，Linux 使用 GTK 4 宿主。Linux 首版支持基础 View、Text、TextInput、tap 和 input。Windows 使用 WinUI 3 宿主。鸿蒙使用 Stage/ArkUI Native Node。鸿蒙运行：\`npm run harmony\`，构建：\`npm run build:harmony\`。需要 DevEco HarmonyOS 6.0.1/API 21 SDK 和主机 LLVM 23（HARMONY_LLVM_CLANG）。构建与签名要求见框架 docs/platforms/harmonyos.md。\n\n调试工具：另开终端运行 \`npm run devtools\`，打开 http://127.0.0.1:8091/__anseronui_devtools，再启动 Debug App。业务代码无需导入或注册 DevTools。命令行用 \`npx anseronui inspect sessions\` 获取页面 ID，再用 \`npx anseronui inspect nodes --pager <pagerId>\`、\`logs\`、\`network\`、\`native\` 检索页面信息；支持过滤、分页及单条详情。正式 Release 构建排除调试插桩。完整说明见[DevTools 文档](node_modules/anseronui/dist/sdk/docs/diagnostics/devtools.md)。\n\n原生插件：使用 \`npm install <插件包>\` 安装到生产依赖，\`npm run check\` 查看已发现插件，再重新构建目标平台。构建自动接入包内的原生源码和注册表；生成文件位于 \`.anseronui/plugins/\`，请勿手动修改。插件发布协议见 AnseronUI 框架 README。\n`);
  writeFileSync(join(target, 'README.md'), '\nAI 开发入口见 [AGENTS.md](AGENTS.md)，其中包含 [TSX 开发 skill](.agents/skills/anseronui-development/SKILL.md) 和 [页面调试 skill](.agents/skills/anseronui-debugging/SKILL.md)。\n', { flag: 'a' });
  writeFileSync(join(target, 'README.md'), [
    ...(localFramework ? [] : ['', '升级时安装目标版本并运行 `npm run setup`。宿主入口可用 `npx anseronui upgrade --dry-run` 预览。见[升级与原生定制](node_modules/anseronui/dist/sdk/docs/guides/project/upgrade.md)。']),
    '', '## 业务契约', '',
    '安装 Lean 4.33.1 后运行 `npm run prove:ci`。默认要求纳入检查的业务函数全部通过。用 `npm run verify` 测试页面交互。',
    '',
    '1. 运行 `npm run --silent contracts:draft`，将新增函数的签名合并到 [business.contracts.json](business.contracts.json)。',
    '2. 按需求填写 `requirement`、`requires` 和 `ensures`。运行 `npm run contracts:write` 生成缺失的 JSDoc。',
    '3. 核对输入范围和边界条件。运行 `npm run --silent prove:ci`，根据 `proofs[].ts2lean.witness` 修复实现后重验。',
    '',
    ...(localFramework ? [] : ['提交 package-lock.json 和需求清单。[GitHub Actions](.github/workflows/business.yml) 在 PR 中对比目标分支规则。详见[业务校验](node_modules/anseronui/dist/sdk/docs/diagnostics/agent-tools.md)。', '']),
  ].join('\n'), {flag:'a'});
  generateNativePlugins(target, []);
  console.log(`Created independent AnseronUI app: ${target}\nApplication ID: ${identifier}\nNext: cd ${JSON.stringify(target)}${localFramework ? '' : ' && npm install'} && npm run setup && npm run ios\nAndroid: npm run android\nmacOS: npm run macos\nLinux: npm run linux`);
}

export function upgradeStandalone(configPath, dryRun) {
  const { app, config } = appContext(configPath);
  return upgradeHosts(app, config, dryRun);
}

export function setupStandalone(configPath, { prepareCompiler = false } = {}) {
  const ctx = appContext(configPath);
  if (ctx.config.schemaVersion !== 2) {
    if (!existsSync(join(framework, 'node_modules/.bin/tsc'))) throw new Error('Install framework dependencies first: npm ci --ignore-scripts');
    const modules = join(ctx.app, 'node_modules');
    if (!existsSync(modules)) symlinkSync(join(framework, 'node_modules'), modules, 'dir');
    const plugins = discoverNativePlugins(ctx.app);
    generateNativePlugins(ctx.app, plugins);
    const config = pluginBuildConfig(ctx.config, framework, plugins);
    const file = join(ctx.app, '.anseronui/build.config.json');
    write(file, JSON.stringify(config, null, 2) + '\n');
    return { ...ctx, framework, config, file };
  }
  // The package is immutable. Each app owns its SDK, compiler sources and AOT staging.
  if (ctx.config.app.framework !== '.anseronui/sdk') throw new Error('schemaVersion 2 requires app.framework = .anseronui/sdk');
  const sdk = join(ctx.app, '.anseronui/sdk');
  const stamp = join(sdk, '.sdk-fingerprint');
  const fingerprint = sdkFingerprint(framework);
  const require = createRequire(join(ctx.app, 'package.json'));
  let installed;
  try { installed = require.resolve('anseronui/package.json'); }
  catch { throw new Error('Install app dependencies first: npm install'); }
  const sdkRequire = createRequire(installed);
  const scriptcManifest = sdkRequire.resolve('scriptc/package.json');
  const scriptcRequire = createRequire(scriptcManifest);
  const resolvers = [sdkRequire, scriptcRequire];
  for (const name of Object.keys(json(scriptcManifest).optionalDependencies ?? {})) {
    try { resolvers.push(createRequire(scriptcRequire.resolve(`${name}/package.json`))); } catch { /* Other host platforms are absent. */ }
  }
  function dependencyDirectory(name) {
    for (const resolver of resolvers) {
      try { return dirname(resolver.resolve(name === 'pnpm' ? name : `${name}/package.json`)); } catch { /* Try the next npm dependency tree. */ }
    }
    throw new Error(`Missing dependency ${name}; reinstall app dependencies with optional dependencies enabled.`);
  }
  // Resolve actual dependency locations, including nested node_modules trees.
  const dependencyPaths = ['typescript', 'json5', 'tsx', 'vite', 'yaml', 'scriptc', 'pnpm', 'pngjs', '@types/node',
    `@scriptc/llvm-${toolchainHost}`, `@scriptc/runtime-${toolchainHost}`, '@scriptc/runtime-wasm32-wasi']
    .flatMap(name => {
      try { return [[name, dependencyDirectory(name)]]; }
      catch (error) { if (name.startsWith('@scriptc/runtime-') && name !== '@scriptc/runtime-wasm32-wasi') return []; throw error; }
    });
  if (!existsSync(stamp) || readFileSync(stamp, 'utf8') !== fingerprint) {
    const backup = backupNativeSources(sdk);
    if (backup) console.warn('Native SDK sources were changed or untracked. Saved a copy before refresh:', backup);
    rmSync(stamp, { force: true });
    for (const directory of ['packages', 'scripts', 'internal']) rmSync(join(sdk, directory), { recursive: true, force: true });
    copySDK(framework, sdk);
    recordNativeSources(sdk);
    write(stamp, fingerprint);
  }
  const modules = join(sdk, 'node_modules');
  mkdirSync(modules, { recursive: true });
  for (const [name, path] of dependencyPaths) {
    const link = join(modules, name);
    if (existsSync(link) && realpathSync(link) === realpathSync(path)) continue;
    rmSync(link, { recursive: true, force: true });
    mkdirSync(dirname(link), { recursive: true }); symlinkSync(path, link, 'dir');
  }
  const plugins = discoverNativePlugins(ctx.app);
  generateNativePlugins(ctx.app, plugins);
  const config = structuredClone(ctx.config);
  const sdkPath = path => posix(relative(sdk, resolve(ctx.app, path)));
  config.sourceDirs = config.sourceDirs.map(sdkPath);
  config.pages.forEach(page => { page.source = sdkPath(page.source); });
  config.web = { ...config.web, viteConfig: sdkPath(config.web.viteConfig), publicDir: sdkPath(config.web.publicDir) };
  const file = join(ctx.app, '.anseronui/build.config.json');
  const buildConfig = pluginBuildConfig(config, sdk, plugins);
  const text = JSON.stringify(buildConfig, null, 2) + '\n';
  if (!existsSync(file) || readFileSync(file, 'utf8') !== text) write(file, text);
  const compilerStamp = join(sdk, '.compiler-fingerprint');
  if (prepareCompiler && (!existsSync(compilerStamp) || readFileSync(compilerStamp, 'utf8') !== fingerprint || !existsSync(join(sdk, 'internal/toolchain/scriptc/packages/compiler/dist/index.js')))) {
    run(process.execPath, ['scripts/prepare-compiler.mjs'], { cwd: sdk, env: { ...process.env, ANSERONUI_SDK_WORKSPACE: '1' } });
    write(compilerStamp, fingerprint);
  }
  return { ...ctx, config: buildConfig, file, framework: sdk };
}
function androidEnvironment() {
  const sdk = process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT ?? join(homedir(), process.platform === 'darwin' ? 'Library/Android/sdk' : 'Android/Sdk');
  return { ...process.env, ANDROID_HOME: sdk, ANDROID_SDK_ROOT: sdk };
}
function javaEnvironment(env) {
  function compatible(home) {
    if (!home) return false;
    const result = spawnSync(join(home, 'bin/java'), ['-version'], { encoding: 'utf8' });
    const version = Number(((result.stderr ?? '') + (result.stdout ?? '')).match(/version "(\d+)/)?.[1]);
    return result.status === 0 && version >= 17 && version <= 22;
  }
  const candidates = [env.JAVA_HOME];
  if (process.platform === 'darwin') {
    const java = spawnSync('/usr/libexec/java_home', ['-v', '17'], { encoding: 'utf8' });
    candidates.push(java.stdout?.trim(), '/Applications/Android Studio.app/Contents/jbr/Contents/Home');
  }
  const home = candidates.find(compatible);
  if (!home) throw new Error('Set JAVA_HOME to JDK 17–22 (recommended 17); Android Studio JBR 21 is also supported.');
  return { ...env, JAVA_HOME: home };
}
export function buildStandalone(configPath, target, { release = false, signed = false, androidAbi } = {}) {
  release ||= signed;
  if (!['web', 'ios', 'ios-device', 'android', 'macos', 'linux', 'windows', 'harmony'].includes(target)) throw new Error('Expected web, ios, ios-device, android, macos, linux, or windows');
  if (signed && target.startsWith('ios') && !process.env.ANSERONUI_IOS_TEAM_ID) throw new Error('Set ANSERONUI_IOS_TEAM_ID to create a signed iOS distribution IPA.');
  if (signed && target === 'android' && !['ANSERONUI_ANDROID_KEYSTORE','ANSERONUI_ANDROID_STORE_PASSWORD','ANSERONUI_ANDROID_KEY_ALIAS','ANSERONUI_ANDROID_KEY_PASSWORD'].every(name => process.env[name])) throw new Error('Set ANSERONUI_ANDROID_KEYSTORE, ANSERONUI_ANDROID_STORE_PASSWORD, ANSERONUI_ANDROID_KEY_ALIAS, and ANSERONUI_ANDROID_KEY_PASSWORD to create signed Android artifacts.');
  if (signed && target === 'macos' && !process.env.ANSERONUI_MACOS_SIGN_IDENTITY) throw new Error('Set ANSERONUI_MACOS_SIGN_IDENTITY to a Developer ID Application certificate for signed distribution.');
  if (target === 'macos') requireMacOS();
  if (target.startsWith('ios') && process.platform !== 'darwin') throw new Error('iOS builds require macOS and Xcode.');
  const ctx = setupStandalone(configPath);
  const { app, config, file, framework } = ctx;
  const plugins = discoverNativePlugins(app);
  generateNativePlugins(app, plugins, ['linux', 'windows'].includes(target) ? undefined : target);
  if (target !== 'web' && config.schemaVersion === 2 && (!existsSync(join(framework, '.compiler-fingerprint')) || readFileSync(join(framework, '.compiler-fingerprint'), 'utf8') !== readFileSync(join(framework, '.sdk-fingerprint'), 'utf8'))) throw new Error('SDK changed; run npm run setup before building.');
  if (target !== 'web' && !existsSync(join(framework, 'internal/toolchain/scriptc/packages/compiler/dist/index.js'))) throw new Error('Run npm run setup from the app first.');
  const env = { ...(target === 'android' ? javaEnvironment(androidEnvironment()) : process.env), ANSERONUI_DEBUG_BUILD: release ? '0' : '1', ANSERONUI_RELEASE_BUILD: release ? '1' : '0' };
  if (target === 'android') env.ANSERONUI_ANDROID_ABI = androidABI(androidAbi ? { ...env, ANSERONUI_ANDROID_ABI: androidAbi } : env).abi;
  if (target === 'android' && release) {
    const ndkDirectory = join(env.ANDROID_HOME, 'ndk');
    env.ANDROID_NDK_ROOT ??= join(ndkDirectory, readdirSync(ndkDirectory).sort((a,b)=>b.localeCompare(a,undefined,{numeric:true}))[0]);
  }
  mkdirSync(join(framework, '.verification'), { recursive: true });
  const lock = join(framework, '.verification/app-build.lock');
  let fd;
  try { fd = openSync(lock, 'wx'); } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    throw new Error(`Another app build holds ${lock}. Run builds serially; remove a stale lock only after confirming the owning build has stopped.`);
  }
  writeFileSync(fd, JSON.stringify({ pid: process.pid, config: file }));
  try {
    const icons = ['web','macos','linux','windows','harmony'].includes(target) ? undefined : generateAppIcons(app, config, target);
    const coreTarget = { ios: release ? 'ios-device' : 'ios-simulator', 'ios-device': 'ios-device', android: 'android', macos: 'macos-arm64', linux: 'linux-x64', windows: 'windows-x64', harmony:'harmony' }[target];
    let core;
    let localCore;
    if (target !== 'web') {
      run(process.execPath, ['scripts/build-core.mjs', coreTarget, file], { env, cwd: framework });
      core = join(framework, '.verification/core-' + coreTarget);
      localCore = join(app, '.verification/core-' + coreTarget);
      mkdirSync(localCore, { recursive: true });
      const localArtifact = 'entry.lib.a';
      copyFileSync(join(core, localArtifact), join(localCore, localArtifact));
      const manifest = json(join(core, 'manifest.json'));
      manifest.localArtifactSha256 = createHash('sha256').update(readFileSync(join(localCore, localArtifact))).digest('hex');
      write(join(localCore, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
    }
    if (target === 'harmony') buildHarmony({framework,app,config,core:localCore,standalone:true,release,requireSignature:signed,plugins});
    else if (target === 'macos') buildMacOS({framework,app,config,core:localCore,standalone:true,release,requireSignature:signed});
    else if (target === 'linux') buildLinux({framework,app,config,core:localCore,standalone:true,release});
    else if (target === 'windows') buildWindows({framework,app,config,core:localCore,standalone:true,release});
    else if (target === 'web') run(process.execPath, [join(framework, 'scripts/web-app.mjs'), 'build', resolve(framework, config.web.viteConfig), app, configPath], { cwd: framework });
    else if (target === 'android') {
      if (signed && !['ANSERONUI_ANDROID_KEYSTORE','ANSERONUI_ANDROID_STORE_PASSWORD','ANSERONUI_ANDROID_KEY_ALIAS','ANSERONUI_ANDROID_KEY_PASSWORD'].every(name => process.env[name])) throw new Error('Set ANSERONUI_ANDROID_KEYSTORE, ANSERONUI_ANDROID_STORE_PASSWORD, ANSERONUI_ANDROID_KEY_ALIAS, and ANSERONUI_ANDROID_KEY_PASSWORD to create signed Android artifacts.');
      const native = join(app, 'platforms/android');
      write(join(native, 'app/src/main/assets/core.manifest.json'), readFileSync(join(core, 'manifest.json')));
      const { abi } = androidABI(env);
      const jni = join(app, '.verification/android-jni', abi); mkdirSync(jni, { recursive: true });
      const library = join(jni, 'libanseronui.so');
      copyFileSync(join(framework, 'packages/render-android/src/main/jniLibs', abi, 'libanseronui.so'), library);
      if (release) {
        const ndk = env.ANDROID_NDK_ROOT;
        const prebuilt = join(ndk, 'toolchains/llvm/prebuilt');
        const host = readdirSync(prebuilt).find(name => name.startsWith(process.platform === 'darwin' ? 'darwin' : 'linux'));
        if (!host) throw new Error(`No Android NDK toolchain found in ${prebuilt}`);
        const objcopy = join(prebuilt, host, 'bin/llvm-objcopy');
        const symbols = join(app, '.verification/android-symbols', abi); mkdirSync(symbols, { recursive: true });
        run(objcopy, ['--only-keep-debug', library, join(symbols, 'libanseronui.so.dbg')], { env });
        run(objcopy, ['--strip-debug', library], { env });
        run(objcopy, ['--add-gnu-debuglink=' + join(symbols, 'libanseronui.so.dbg'), library], { env });
      }
      const gradle = readFileSync(join(native, 'app/build.gradle'), 'utf8');
      const legacyIcons = config.app.icon !== undefined && !gradle.includes('scripts/hosts/android/app.gradle') && !gradle.includes('// AnseronUI app icon integration');
      const init = legacyIcons ? ['--init-script', join(framework, 'scripts/hosts/android/legacy-icons.gradle')] : [];
      run(join(native, 'gradlew'), ['-p', native, ...init, `-PanseronuiAbi=${abi}`, ...(release ? [':app:assembleRelease', ':app:bundleRelease'] : [':app:assembleDebug']), '--console=plain'], { env });
    } else {
      write(join(app, 'platforms/ios/core.manifest.json'), readFileSync(join(core, 'manifest.json')));
      // App-owned legacy generators still emit platforms/ios/App.xcodeproj.
      const generated = join(app, '.anseronui/ios/App.xcodeproj/project.pbxproj');
      rmSync(generated, { force: true });
      run('python3', [join(app, 'scripts/generate-ios-project.py')]);
      const projectFile = existsSync(generated) ? generated : join(app, 'platforms/ios/App.xcodeproj/project.pbxproj');
      const project = dirname(projectFile);
      integrateIOSIcons(app, icons, { projectFile });
      if (release) {
        const archive = join(app, '.verification/ios-release/App.xcarchive');
        const team = process.env.ANSERONUI_IOS_TEAM_ID;
        if (signed && !team) throw new Error('Set ANSERONUI_IOS_TEAM_ID to create a signed iOS distribution IPA.');
        const exportMethod = process.env.ANSERONUI_IOS_EXPORT_METHOD ?? 'app-store-connect';
        if (!['app-store-connect', 'ad-hoc', 'development', 'enterprise'].includes(exportMethod)) throw new Error('ANSERONUI_IOS_EXPORT_METHOD must be app-store-connect, ad-hoc, development, or enterprise.');
        const args = ['-project', project, '-scheme', 'App', '-configuration', 'Release', '-sdk', 'iphoneos', '-derivedDataPath', join(app, '.verification/ios-release/DerivedData'), '-archivePath', archive, 'ARCHS=arm64'];
        if (team) args.push(`DEVELOPMENT_TEAM=${team}`, 'CODE_SIGN_STYLE=Automatic', 'CODE_SIGNING_ALLOWED=YES', '-allowProvisioningUpdates');
        else args.push('CODE_SIGNING_ALLOWED=NO');
        args.push('archive');
        run('xcodebuild', args);
        if (team) {
          const exportPath = join(app, '.verification/ios-release/export');
          const exportOptions = join(app, '.verification/ios-release/ExportOptions.plist');
          const escapedTeam = team.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
          write(exportOptions, `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict><key>method</key><string>${exportMethod}</string><key>teamID</key><string>${escapedTeam}</string><key>signingStyle</key><string>automatic</string></dict></plist>\n`);
          run('xcodebuild', ['-exportArchive', '-archivePath', archive, '-exportPath', exportPath, '-exportOptionsPlist', exportOptions, '-allowProvisioningUpdates']);
        }
      } else {
        run('xcodebuild', ['-project', project, '-scheme', 'App', '-configuration', 'Debug', '-sdk', target === 'ios' ? 'iphonesimulator' : 'iphoneos', '-derivedDataPath', join(app, '.verification/' + target), ...(target === 'ios' ? ['CODE_SIGNING_ALLOWED=YES', 'CODE_SIGN_IDENTITY=-'] : ['CODE_SIGNING_ALLOWED=NO']), 'ARCHS=arm64', 'build']);
      }
    }
  } finally { closeSync(fd); rmSync(lock); }
}
export function typecheckStandalone(configPath) {
  const { app, framework } = setupStandalone(configPath);
  run(process.execPath, [join(framework, 'node_modules/typescript/bin/tsc'), '-p', join(app, 'tsconfig.json')]);
}
export function devStandalone(configPath) {
  const { app, config, framework } = setupStandalone(configPath);
  run(process.execPath, [join(framework, 'scripts/web-app.mjs'), 'dev', resolve(framework, config.web.viteConfig), app, configPath], { cwd: app });
}
export function selectIOS(devices, requested) {
  const available = Object.values(devices).flat().filter(device => device.isAvailable);
  if (requested) {
    const matches = available.filter(device => device.udid === requested || device.name === requested);
    if (matches.length !== 1) throw new Error(`iOS device is missing or ambiguous: ${requested}. Use a UUID from xcrun simctl list devices available.`);
    return matches[0];
  }
  const booted = available.filter(device => device.state === 'Booted');
  if (booted.length > 1) throw new Error('Multiple iOS simulators are booted; specify --device <UUID>.');
  if (booted.length === 1) return booted[0];
  const phone = available.find(device => device.name.startsWith('iPhone'));
  if (!phone) throw new Error('No available iPhone simulator. Install an iOS runtime and create a device in Xcode Device Hub.');
  return phone;
}
export function selectAndroid(devices, requested) {
  const rows = devices.split(/\r?\n/).map(line => line.trim().split(/\s+/)).filter(parts => parts.length >= 2 && !parts[0].startsWith('List') && !parts[0].startsWith('*'));
  if (requested) {
    const row = rows.find(([serial]) => serial === requested);
    if (!row || row[1] !== 'device') throw new Error(`Android device ${requested} is ${row?.[1] ?? 'not connected'}. Check adb devices and authorize USB debugging.`);
    return requested;
  }
  const ready = rows.filter(([, state]) => state === 'device');
  if (ready.length > 1) throw new Error('Multiple Android devices connected; specify --device <serial>.');
  if (ready.length === 1) return ready[0][0];
  if (rows.length) throw new Error('Android devices are offline or unauthorized. Check adb devices before retrying.');
  return null;
}
async function untilReady(check, description, timeout = 180000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { if (check()) return; await delay(1000); }
  throw new Error(`Timed out waiting for ${description}.`);
}
export async function runStandalone(configPath, target, options = {}) {
  if (!['ios', 'android', 'macos', 'linux', 'windows', 'harmony'].includes(target)) throw new Error('run supports ios (simulator), android, macos, linux, windows, or harmony.');
  if (target === 'macos' && (options.device || options.avd)) throw new Error('macOS runs locally; --device and --avd are not supported.');
  if (options.device && options.avd) throw new Error('Choose --device or --avd, not both.');
  if (target === 'ios' && options.avd) throw new Error('--avd is Android-only.');
  if (target === 'harmony') {
    if (options.avd) throw new Error('--avd is Android-only. Start the Harmony emulator in DevEco Device Manager.');
    const cfg = json(configPath); const app = cfg.app?.applicationId ? dirname(resolve(configPath)) : framework;
    if (options['dry-run']) { console.log(JSON.stringify({platform:'harmony',minimumApi:21,build:!options['no-build'],device:options.device??'auto',steps:['build HAP','sign for emulator or use DevEco signing','install','start EntryAbility']},null,2)); return; }
    if (!options['no-build']) {
      if (cfg.app?.applicationId) buildStandalone(configPath,target);
      else run(process.execPath,['scripts/build-app.mjs','harmony'],{env:{...process.env,ANSERONUI_CONFIG:resolve(configPath)}});
    }
    runHarmony({app,device:options.device});return;
  }
  const { app, config } = appContext(configPath);
  if (target === 'linux') {
    if (options['dry-run']) { console.log(JSON.stringify({ platform: 'linux', build: !options['no-build'], applicationId: config.app.applicationId, steps: ['build GTK 4 host and Core', 'launch locally'] }, null, 2)); return; }
    if (process.platform !== 'linux') throw new Error('Linux desktop apps require a Linux host.');
    if (!options['no-build']) buildStandalone(configPath, target);
    runLinux(app, config);
    return;
  }
  if (target === 'windows') {
    if (options['dry-run']) { console.log(JSON.stringify({ platform: 'windows', build: !options['no-build'], applicationId: config.app.applicationId, steps: ['build WinUI 3 host and Core DLL', 'launch locally'] }, null, 2)); return; }
    if (process.platform !== 'win32') throw new Error('Windows desktop apps require a Windows host.');
    if (!options['no-build']) buildStandalone(configPath, target);
    runWindows(app, config);
    return;
  }
  if (target === 'macos') {
    if (options['dry-run']) {
      console.log(JSON.stringify({platform:target,build:!options['no-build'],applicationId:config.app.applicationId,steps:[...(!options['no-build'] ? ['build'] : []),'validate app','launch locally']},null,2));
      return;
    }
    requireMacOS();
    if (!options['no-build']) buildStandalone(configPath,target);
    const artifact = validateMacOSBuild(app,config.buildId);
    run('open',['-n',artifact]);
    console.log(`Launched ${config.app.name} on macOS.`);
    return;
  }
  if (options['dry-run']) {
    console.log(JSON.stringify({ platform: target, build: !options['no-build'], applicationId: config.app.applicationId, device: options.device ?? 'auto', avd: options.avd ?? null, steps: ['select/boot device', ...(!options['no-build'] ? ['build'] : []), 'install', 'launch'] }, null, 2));
    return;
  }
  if (target === 'ios') {
    if (process.platform !== 'darwin') throw new Error('iOS requires macOS and Xcode.');
    const device = selectIOS(JSON.parse(output('xcrun', ['simctl', 'list', 'devices', 'available', '--json'])).devices, options.device);
    console.log(`iOS simulator: ${device.name} (${device.udid})`);
    if (device.state !== 'Booted') run('xcrun', ['simctl', 'boot', device.udid]);
    await untilReady(() => {
      const devices = JSON.parse(output('xcrun', ['simctl', 'list', 'devices', '--json'])).devices;
      return Object.values(devices).flat().some(item => item.udid === device.udid && item.state === 'Booted');
    }, 'iOS simulator boot');
    // Simulator.app was replaced by Device Hub in newer Xcode releases.
    spawnSync('open', ['-a', 'Simulator'], { stdio: 'ignore' }).status === 0 || spawnSync('open', ['-b', 'com.apple.dt.Devices'], { stdio: 'ignore' });
    if (!options['no-build']) buildStandalone(configPath, target);
    const artifact = join(app, '.verification/ios/Build/Products/Debug-iphonesimulator/App.app');
    if (!existsSync(artifact)) throw new Error('iOS app missing. Run npm run build:ios first.');
    run('xcrun', ['simctl', 'install', device.udid, artifact]);
    run('xcrun', ['simctl', 'launch', '--terminate-running-process', device.udid, config.app.applicationId]);
  } else {
    const env = androidEnvironment();
    const adb = join(env.ANDROID_HOME, 'platform-tools', process.platform === 'win32' ? 'adb.exe' : 'adb');
    const emulator = join(env.ANDROID_HOME, 'emulator', process.platform === 'win32' ? 'emulator.exe' : 'emulator');
    if (!existsSync(adb)) throw new Error(`adb not found at ${adb}. Set ANDROID_HOME to your SDK.`);
    const adbOut = args => output(adb, args, { env });
    let serial = options.avd ? null : selectAndroid(adbOut(['devices']), options.device);
    if (options.avd || !serial) {
      const avds = output(emulator, ['-list-avds'], { env }).split(/\r?\n/).filter(Boolean);
      const name = options.avd ?? (avds.length === 1 ? avds[0] : null);
      if (!name || !avds.includes(name)) throw new Error(`Select an available AVD with --avd <name>: ${avds.join(', ') || '(none; create one in Android Studio)'}`);
      const running = adbOut(['devices']).split(/\r?\n/).filter(line => /^emulator-\d+\s+device/.test(line)).map(line => line.split(/\s+/)[0]);
      serial = running.find(id => adbOut(['-s', id, 'emu', 'avd', 'name']).split(/\r?\n/)[0] === name);
      if (!serial) {
        console.log(`Starting Android AVD: ${name}`);
        const logPath = join(app, '.verification/emulator.log'); mkdirSync(dirname(logPath), { recursive: true });
        const log = openSync(logPath, 'a');
        const child = spawn(emulator, ['-avd', name, '-no-snapshot-save'], { env, detached: true, stdio: ['ignore', log, log] });
        let startError;
        child.on('error', error => { startError = error; });
        child.on('exit', (code, signal) => { startError = new Error(`Emulator exited (${signal ?? code}); see ${logPath}`); });
        child.unref(); closeSync(log);
        await untilReady(() => {
          if (startError) throw startError;
          const devices = adbOut(['devices']).split(/\r?\n/).filter(line => /^emulator-\d+\s+device/.test(line)).map(line => line.split(/\s+/)[0]);
          serial = devices.find(id => adbOut(['-s', id, 'emu', 'avd', 'name']).split(/\r?\n/)[0] === name);
          return !!serial;
        }, `Android AVD ${name}; see ${logPath}`);
      }
    }
    console.log(`Android device: ${serial}`);
    await untilReady(() => adbOut(['-s', serial, 'shell', 'getprop', 'sys.boot_completed']) === '1', 'Android boot');
    const abi = adbOut(['-s', serial, 'shell', 'getprop', 'ro.product.cpu.abilist']);
    const selected = androidABI(env, abi);
    if (!options['no-build']) buildStandalone(configPath, target, { androidAbi: selected.abi });
    else {
      const manifestPath = join(app, '.verification/core-android/manifest.json');
      const builtABI = existsSync(manifestPath) ? json(manifestPath).targetIdentity?.abi ?? 'arm64-v8a' : 'arm64-v8a';
      androidABI({ ANSERONUI_ANDROID_ABI: builtABI }, abi);
      if (env.ANSERONUI_ANDROID_ABI && selected.abi !== builtABI) throw new Error(`Existing APK was built for ${builtABI}; rebuild for ${selected.abi} before --no-build.`);
    }
    const apk = join(app, 'platforms/android/app/build/outputs/apk/debug/app-debug.apk');
    if (!existsSync(apk)) throw new Error('APK missing. Run npm run build:android first.');
    run(adb, ['-s', serial, 'reverse', 'tcp:8091', 'tcp:8091'], { env });
    run(adb, ['-s', serial, 'install', '-r', apk], { env });
    const result = output(adb, ['-s', serial, 'shell', 'am', 'start', '-W', '-S', '-n', `${config.app.applicationId}/.MainActivity`], { env });
    if (/Error:|Status:\s*(?!ok)\w+/i.test(result)) throw new Error(result);
    console.log(result);
  }
  console.log(`Launched ${config.app.name} (${config.app.applicationId}) on ${target}.`);
}
