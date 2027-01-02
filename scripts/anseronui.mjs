#!/usr/bin/env node

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, relative, resolve, join, sep } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { createStandalone, upgradeStandalone, buildStandalone, runStandalone, setupStandalone, typecheckStandalone, devStandalone } from "./standalone-app.mjs";

import { discoverNativePlugins } from "./native-plugins.mjs";
import { validateIconConfig } from "./app-icons.mjs";

const frameworkRoot = resolve(fileURLToPath(new URL("../", import.meta.url)));
const requestedCommand = process.argv[2] ?? "help";
const command = ["--help", "-h"].includes(requestedCommand) ? "help" : ["--version", "-v"].includes(requestedCommand) ? "version" : requestedCommand;
const args = process.argv.slice(3);
// Component IDs and editable numeric values can be negative. parseArgs treats
// a separate negative argument as an option, so bind these numeric values.
if (command === 'inspect') for (let i = 0; i < args.length - 1; i++) {
  if (['--id', '--value'].includes(args[i]) && /^-(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(args[i + 1])) args.splice(i, 2, args[i] + '=' + args[i + 1]);
}
let parsed;

function fail(message) { console.error(`AnseronUI: ${message}`); process.exitCode = 1; }
function valueAfter(name, fallback = undefined) { return parsed.values[name.replace(/^--/, '')] ?? fallback; }
function has(name) { return !!parsed.values[name.replace(/^--/, '')]; }
function sanitizeName(value) {
  const name = String(value).trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
  if (!/^[a-z][a-z0-9_-]*$/.test(name)) throw new Error(`Invalid app name: ${value}`);
  return name;
}
function write(path, contents, force = false) {
  if (existsSync(path) && !force) throw new Error(`File already exists: ${path}`);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, contents);
}
function json(path) { return JSON.parse(readFileSync(path, "utf8")); }
function appConfigPath(path) { return resolve(path, "anseronui.config.json"); }
function run(commandName, commandArgs, env = process.env) {
  const result = spawnSync(commandName, commandArgs, { cwd: frameworkRoot, stdio: "inherit", env });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

function createApp() {
  const target = parsed.positionals[0];
  if (!target) throw new Error("Usage: anseronui create <directory> [--name AppName] [--application-id com.example.app]");
  createStandalone(target, { name: parsed.values.name, applicationId: parsed.values['application-id'], force: parsed.values.force, localFramework: parsed.values['local-framework'], packageSpec: parsed.values.package });
}

function integrateApp() {
  const requested = parsed.positionals[0];
  if (!requested) throw new Error("Usage: anseronui integrate <existing-project> [--force]");
  const target = resolve(process.cwd(), requested);
  if (!existsSync(target)) throw new Error(`Existing project does not exist: ${target}`);
  const force = has("--force");
  const name = sanitizeName(valueAfter("--name", target.split(/[\\/]/).filter(Boolean).pop() ?? "anseronui-app"));
  const configPath = appConfigPath(target);
  if (existsSync(configPath) && !force) throw new Error(`${configPath} already exists; use --force only after reviewing the existing config`);
  const pageDir = join(target, "src/anseronui/pages");
  const pageRelative = relative(frameworkRoot, pageDir).split(sep).join("/");
  const config = {
    buildId: `${name}-anseronui`,
    sourceDirs: [pageRelative],
    pages: [{ name: "home", source: `${pageRelative}/home.tsx`, export: "homePage" }],
  };
  write(configPath, JSON.stringify(config, null, 2) + "\n", force);
  write(join(pageDir, "home.tsx"), `import { Text, View, definePage } from "@anseronui/ui";\nimport type { UIElement } from "@anseronui/ui";\n\nexport function Home(): UIElement {\n  return <View style={{ flexGrow: 1, padding: 24 }}>\n    <Text style={{ fontSize: 22, fontWeight: "bold" }}>AnseronUI 已接入</Text>\n  </View>;\n}\n\nexport const homePage = definePage("home", Home);\n`, force);
  write(join(target, "ANSERONUI_INTEGRATION.md"), `# AnseronUI 接入清单\n\n此文件由 \`anseronui integrate\` 生成，保留现有应用入口，由业务宿主决定挂载位置。\n\n## 1. 构建配置\n\n- 页面配置：\`anseronui.config.json\`\n- TSX 页面目录：\`src/anseronui/pages\`\n- 在框架仓库根目录运行：\`npm run prepare:compiler\`，然后使用 \`npm run anseronui -- build web --config ${relative(frameworkRoot, configPath).split(sep).join("/")}\` 或对应原生 target。\n\n## 2. iOS\n\n将 \`packages/render-ios\` 作为 Swift Package 或源码 target 引入，创建 \`AnseronUIRenderView\`，约束尺寸后调用：\n\n\`pageView.load(page: "home")\`\n\n页面销毁时调用 \`pageView.destroy()\`。\n\n## 3. Android\n\n将 \`packages/render-android\` 作为 Gradle module/AAR 引入，在 Activity 或 Fragment 中添加 \`AnseronUIRenderView\`，布局完成后调用：\n\n\`pageView.load("home")\`\n\n宿主销毁时调用 \`pageView.destroy()\`。\n\n## 4. Web\n\n使用 \`@anseronui/render-web\` 的 \`BrowserReferenceHost\`，传入共享页面，并调用 \`host.mount("home", width, height)\`。使用 Vite 将 TSX 和框架运行时打包成 JavaScript。\n\n## 5. macOS\n\n将 \`packages/render-macos\` 作为 Swift Package 或源码 target 引入，编译 C transport 并链接 \`macos-arm64\` Core archive。创建 AppKit \`AnseronUIRenderView\`，约束到 NSWindow 内容区域后调用 \`pageView.load(page: "home")\`，结束使用时调用 \`pageView.destroy()\`。具体链接步骤与最低系统验证边界见框架的 \`packages/render-macos/README.md\`。\n\n## 6. 业务迁移建议\n\n先把一个页面接入并验证布局、事件和模块，再逐页把原有页面迁移到 \`src/anseronui/pages\`。原有导航、网络和状态管理可以继续保留，由宿主或 AnseronUI module 适配。\n`, force);
  console.log(`AnseronUI integration files created in: ${target}`);
  console.log(`Review ${join(target, "ANSERONUI_INTEGRATION.md")} before linking native targets.`);
}

function checkApp(quiet = false) {
  const configPath = resolve(process.cwd(), valueAfter("--config", "anseronui.config.json"));
  if (!existsSync(configPath)) throw new Error(`Config not found: ${configPath}`);
  const config = json(configPath);
  validateIconConfig(dirname(configPath), config);
  const harmonyPermissions = config.harmony?.permissions ?? [];
  if (!Array.isArray(harmonyPermissions) || harmonyPermissions.some(permission => typeof permission !== 'string' || !/^ohos\.permission\.[A-Z_]+$/.test(permission))) throw new Error('harmony.permissions must contain valid ohos.permission names');
  if (!/^[a-z][a-z0-9_-]*$/.test(config.buildId ?? "")) throw new Error("buildId must start with a lowercase letter");
  if (!Array.isArray(config.pages) || config.pages.length === 0) throw new Error("pages must contain at least one page");
  const names = new Set();
  for (const page of config.pages) {
    if (!/^[A-Za-z_$][\w$]*$/.test(page.export ?? "")) throw new Error(`Invalid page export: ${page.export}`);
    if (names.has(page.export)) throw new Error(`Duplicate page export: ${page.export}`);
    names.add(page.export);
    const sourceCandidates = config.schemaVersion === 2 ? [resolve(dirname(configPath), page.source)] : [resolve(frameworkRoot, page.source), resolve(dirname(configPath), page.source)];
    if (!sourceCandidates.some(existsSync)) throw new Error(`Page source not found: ${page.source}`);
  }
  let plugins = [];
  if (config.app && existsSync(join(dirname(configPath), "node_modules"))) {
    plugins = discoverNativePlugins(dirname(configPath));
    if (!quiet) console.log(`AnseronUI packages: ${plugins.map(plugin => plugin.name).join(", ") || "(none)"}`);
  }
  if (quiet) return {config, configPath, plugins: plugins.map(p=>p.name)};
  console.log(`AnseronUI config OK: ${configPath}`);
  console.log(`Pages: ${config.pages.map(page => page.source).join(", ")}`);
}

function buildApp() {
  const target = parsed.positionals[0];
  if (!target || !["ios", "ios-device", "android", "web", "macos", "linux", "windows", "harmony"].includes(target)) throw new Error("Usage: anseronui build <ios|ios-device|android|web|macos|linux|windows|harmony> --config path");
  const config = resolve(process.cwd(), valueAfter("--config", "anseronui.config.json"));
  if (!existsSync(config)) throw new Error(`Config not found: ${config}`);
  const release = parsed.values.release ?? false;
  const signed = parsed.values.signed ?? false;
  if (json(config).app?.applicationId) buildStandalone(config, target, { release: release || signed, signed });
  else run(process.execPath, ["scripts/build-app.mjs", target], { ...process.env, ANSERONUI_CONFIG: config, ANSERONUI_RELEASE_BUILD: release || signed ? '1' : '', ANSERONUI_SIGNED_BUILD: signed ? '1' : '' });
}

try {
  parsed = parseArgs({ args, allowPositionals: true, options: {
    name: { type: 'string' }, 'application-id': { type: 'string' }, config: { type: 'string' },
    pager: { type: 'string' }, query: { type: 'string' }, q: { type: 'string' }, id: { type: 'string' }, server: { type: 'string' }, port: { type: 'string' }, host: { type: 'string' }, limit: { type: 'string' }, offset: { type: 'string' }, status: { type: 'string' }, level: { type: 'string' }, tag: { type: 'string' }, target: { type: 'string' }, key: { type: 'string' }, value: { type: 'string' },
    certify:{type:'boolean'}, proofs:{type:'string'}, 'target-object':{type:'string'}, 'max-live':{type:'string'},
    compose:{type:'boolean'}, induct:{type:'string',multiple:true}, resource:{type:'string',multiple:true},
    ci:{type:'boolean'}, draft:{type:'boolean'}, 'write-contracts':{type:'boolean'}, baseline:{type:'string'},
    memory: {type:'boolean'}, strict: {type:'boolean'}, framework: {type:'boolean'}, json: {type:'boolean'}, page:{type:'string'}, file:{type:'string'}, 'config-only':{type:'boolean'},
    issues:{type:'boolean'}, before:{type:'string'}, after:{type:'string'}, affected:{type:'boolean'},
    device: { type: 'string' }, avd: { type: 'string' },
    package: { type: 'string' }, 'local-framework': { type: 'boolean' }, force: { type: 'boolean' }, 'no-build': { type: 'boolean' }, 'dry-run': { type: 'boolean' }, release: { type: 'boolean' }, signed: { type: 'boolean' },
  } });
  const modes = ['ci','draft','write-contracts'].filter(k => parsed.values[k]);
  const {certify, proofs, 'target-object':targetObject, 'max-live':maxLive} = parsed.values;
  if (!certify && (parsed.values.compose || parsed.values.induct || parsed.values.resource))
    throw Object.assign(Error('--compose, --induct and --resource require prove --certify'), {usage:true});
  for (const key of ['induct','resource']) {
    if (!parsed.values[key]) continue;
    const pairs = parsed.values[key].map(pair => pair.split('='));
    if (pairs.some(pair => pair.length !== 2 || pair.some(name => !/^[a-zA-Z_$][\w$]*$/.test(name))) ||
        new Set(pairs.map(([name]) => name)).size !== pairs.length)
      throw Object.assign(Error('Expected unique --' + key + ' name=name pairs'), {usage:true});
    parsed.values[key] = Object.fromEntries(pairs);
  }
  if (certify && (command !== 'prove' || !parsed.values.file || parsed.values.memory || parsed.values.framework || modes.length))
    throw Object.assign(Error('Use prove --certify --file path for translation certificates'), {usage:true});
  if (proofs !== undefined && (!certify || !proofs.trim()))
    throw Object.assign(Error('--proofs requires --certify and an explicit trusted file'), {usage:true});
  if (targetObject !== undefined || maxLive !== undefined) {
    if (!parsed.values.memory || !parsed.values.file ||
        (targetObject !== undefined && !/^[a-zA-Z_$][\w$]*$/.test(targetObject)) ||
        (maxLive !== undefined && (!/^\d+$/.test(maxLive) || !Number.isSafeInteger(Number(maxLive)))))
      throw Object.assign(Error('Use prove --memory --file path with --target-object parameter or --max-live N (nonnegative safe integer)'), {usage:true});
  }
  if (parsed.values.baseline !== undefined && (!parsed.values.ci || !parsed.values.baseline.trim()))
    throw Object.assign(Error('--baseline requires prove --ci and a file'), {usage:true});
  if (modes.length && (command !== 'prove' || modes.length > 1 || parsed.values.memory ||
      parsed.values.file || parsed.values.page || (!parsed.values.ci && parsed.values.framework)))
    throw Object.assign(Error('Choose one full-app prove mode: --ci, --draft or --write-contracts'), {usage:true});
  if (parsed.values.memory && command!=='prove') throw Object.assign(Error('--memory requires prove'),{usage:true});
  if (parsed.values.strict && !parsed.values.memory) throw Object.assign(Error('--strict requires prove --memory'),{usage:true});
  if (parsed.values.framework && command!=='prove') throw Object.assign(Error('--framework requires prove'),{usage:true});
  if (command === "version") console.log(json(join(frameworkRoot, "package.json")).version);
  else if (command === 'inspect') console.log(JSON.stringify(await (await import('./devtools-cli.mjs')).devtoolsCLI(parsed.positionals[0], parsed.values), null, 2));
  else if (command === 'devtools') {
    await import('tsx/esm/api').then(({register}) => register());
    const {startDevtoolsServer} = await import('../packages/devtools/src/server.ts');
    const service = await startDevtoolsServer({port:Number(parsed.values.port ?? 8091),host:parsed.values.host});
    console.log(`AnseronUI DevTools: http://127.0.0.1:${service.port}/__anseronui_devtools`);
    for (const signal of ['SIGINT','SIGTERM']) process.once(signal, () => { void service.close().then(() => process.exit()); });
  }
  else if (command === "create") createApp();
  else if (command === 'upgrade') {
    if (parsed.positionals.length || Object.keys(parsed.values).some(key => !['config', 'dry-run', 'json'].includes(key)))
      throw new Error('Usage: anseronui upgrade [--dry-run] [--json] [--config path]');
    const report = upgradeStandalone(resolve(parsed.values.config ?? 'anseronui.config.json'), has('--dry-run'));
    if (has('--json')) console.log(JSON.stringify(report, null, 2));
    else {
      console.log(report.dryRun ? 'Preview only. No files changed.' : 'Host upgrade for the installed SDK.');
      for (const { action, path } of report.files) console.log(action.padEnd(8), path);
      if (report.directory) console.log('Originals and suggestions:', report.directory);
      if (report.files.some(file => file.action === 'review')) console.log('Review files were left untouched. Merge any needed changes manually.');
      if (!report.dryRun) console.log('Next: npm run setup, then rebuild the app.');
    }
  }
  else if (command === "integrate") integrateApp();
  else if (['check','describe','simulate','verify','prove'].includes(command)) {
    const options = parsed.values;
    if (parsed.positionals.length > 1 || (command==='check' && parsed.positionals.length))
      throw Object.assign(Error('Unexpected positional argument'),{usage:true});
    if (options['config-only'] && (command!=='check'||options.page||options.file||options.target||options.affected))
      throw Object.assign(Error('Use --config-only by itself with check'),{usage:true});
    if (options['config-only'] && command === 'check' && !options.json) checkApp();
    else {
      const config = command === 'describe' ? {} : checkApp(true);
      let result = {ok:true, stages:['config'], diagnostics:[]};
      if (!options['config-only']) {
        const appTS = config.configPath && join(dirname(config.configPath),'tsconfig.json');
        const frameworkTS = join(frameworkRoot,'tsconfig.framework.json');
        if (appTS && existsSync(appTS)) process.env.TSX_TSCONFIG_PATH = appTS;
        else if (appTS && existsSync(frameworkTS)) process.env.TSX_TSCONFIG_PATH = frameworkTS;
        await import('tsx/esm/api').then(({register}) => register());
        const agent = await import('./agent/index.mjs');
        result = await agent.execute(command, parsed.positionals[0], options, config);
      }
      if (command === 'check' && config.config.app) result.plugins = config.plugins;
      if (!result.ok) process.exitCode = result.diagnostics?.some(d=>d.code==='LEAN_UNAVAILABLE') ? 2 : 1;
      if (options.json || command !== 'check') console.log(JSON.stringify(result, null, 2));
      else {
        if (result.plugins) console.log('AnseronUI packages: ' + (result.plugins.join(', ') || '(none)'));
        for (const d of result.diagnostics) console.error(`${d.file}:${d.line}:${d.column} ${d.code} ${d.message}  ${d.suggestion}`);
        console.log('AnseronUI', result.stages.join(', '), result.ok ? 'OK' : 'failed');
      }
    }
  }
  else if (command === "build") buildApp();
  else if (command === "run") await runStandalone(resolve(process.cwd(), parsed.values.config ?? 'anseronui.config.json'), parsed.positionals[0], parsed.values);
  else if (command === "setup") setupStandalone(resolve(process.cwd(), parsed.values.config ?? 'anseronui.config.json'), { prepareCompiler: true });
  else if (command === "typecheck") typecheckStandalone(resolve(process.cwd(), parsed.values.config ?? 'anseronui.config.json'));
  else if (command === "dev" && parsed.positionals[0] === 'web') devStandalone(resolve(process.cwd(), parsed.values.config ?? 'anseronui.config.json'));
  else {
    if (command !== 'help') throw new Error(`Unknown command: ${command}`);
    console.log(`AnseronUI CLI

  create <directory> [--name AppName] [--application-id com.example.app] [--package specifier] [--local-framework] [--force]
  upgrade [--dry-run] [--json] [--config path]  Migrate hosts to the installed SDK
  setup | typecheck [--config path]\n  check [--config-only | --page name | --file path] [--target platform] [--config path] [--json]\n  prove [--framework] [--memory [--strict]] [--page name | --file path] [--config path] [--json]\n  prove --certify --file path [--proofs trusted.json] [--compose] [--induct step=init] [--resource acquire=release] [--config path] [--json]\n  prove --memory --file path [--target-object parameter] [--max-live N] [--strict] [--json]\n  prove --ci [--baseline file] [--framework] [--config path] [--json]\n  prove --draft | --write-contracts [--config path] [--json]\n  describe [name] [--target platform] [--json]\n  simulate <flow.yaml|flow.json> | simulate --page name [--json]\n  verify [--page name | --affected] [--json]
  build <ios|ios-device|android|web|macos|linux|windows|harmony> [--release|--signed] [--config path]
  run ios [--device UUID-or-name] [--no-build] [--dry-run] [--config path]
  run android [--device serial | --avd name] [--no-build] [--dry-run] [--config path]
  run harmony [--device hdc-target] [--no-build] [--dry-run] [--config path]
  run macos [--no-build] [--dry-run] [--config path]
  run linux [--no-build] [--dry-run] [--config path]
  run windows [--no-build] [--dry-run] [--config path]
  dev web [--config path]
  devtools [--port 8091] [--host 127.0.0.1]
  inspect <sessions|layout|accessibility|diff|logs|network|native|nodes|log-detail|network-detail|native-detail|node-detail|props|state|edit|shot> [--pager id] [--query text] [--id id] [--server URL]
  integrate <existing-project> [--name app-name] [--force]

From a generated app: npm run ios / npm run android / npm run macos / npm run linux / npm run windows.
iOS run targets simulators. Use --release for production builds; store distribution requires platform signing credentials.`);
  }
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  const usage = error.code?.startsWith('ERR_') || /missing dependency|Config not found|Cannot find (module|package)/i.test(message) || error.usage || error.code === 'ENOENT';
  if (args.includes('--json')) console.log(JSON.stringify({ok:false,diagnostics:[{stage:parsed ? command : 'cli',code:usage?'CLI_ARGUMENT_OR_ENVIRONMENT':'INVALID_'+command.toUpperCase(),severity:'error',message,suggestion:'Check the command arguments, configuration and installed dependencies.'}]}));
  else fail(message);
  process.exitCode = usage ? 2 : 1;
}
