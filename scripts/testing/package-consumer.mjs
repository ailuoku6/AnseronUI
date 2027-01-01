import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { command } from './process.mjs';

const root = realpathSync(fileURLToPath(new URL('../../', import.meta.url)));
const json = path => JSON.parse(readFileSync(path, 'utf8'));
const manifest = json(join(root, 'package.json'));
const output = join(root, '.verification/tests/consumer');
const inside = (dir, file) => file === dir || file.startsWith(dir + sep);
const integrity = file => 'sha512-' + createHash('sha512').update(readFileSync(file)).digest('base64');

export function consumerEnv(env) {
  const clean = { ...env };
  for (const key of Object.keys(clean)) {
    if (/^(?:NODE_PATH|NODE_OPTIONS|INIT_CWD|ANSERONUI_.*|npm_package_.*|npm_lifecycle_.*|npm_config_(?:dry_run|ignore_scripts|local_prefix|prefix|workspace|workspaces|omit|include|package_lock))$/i.test(key)) delete clean[key];
  }
  clean.PATH = clean.PATH.split(delimiter).filter(dir => dir && !dir.split(sep).includes('node_modules') && !inside(root, resolve(dir))).join(delimiter);
  clean.npm_config_audit = 'false';
  clean.npm_config_fund = 'false';
  clean.npm_config_fetch_retries = '2';
  return clean;
}

export function checkInstallation(dir, pack) {
  const modules = join(realpathSync(dir), 'node_modules');
  const pkg = join(modules, 'anseronui');
  const installed = json(join(pkg, 'package.json'));
  const locked = json(join(dir, 'package-lock.json')).packages['node_modules/anseronui'];
  assert.equal(realpathSync(pkg), pkg, 'Expected an extracted npm package');
  assert.equal(installed.name, 'anseronui');
  assert.equal(installed.version, pack.version);
  assert.equal(locked.version, pack.version);
  assert.equal(locked.integrity, pack.integrity, 'Installed package differs from the candidate');
  assert.match(locked.resolved, /^file:.*\.tgz$/);
  assert.equal(realpathSync(join(modules, '.bin/anseronui')), join(pkg, installed.bin.anseronui));
  const sdk = createRequire(join(pkg, 'package.json'));
  for (const name of Object.keys(installed.dependencies)) {
    const file = sdk.resolve(name === 'pnpm' ? name : name + '/package.json');
    assert(inside(modules, realpathSync(file)), 'Dependency outside consumer: ' + name);
  }
  const ts = json(sdk.resolve('typescript/package.json')).version;
  assert.match(ts, /^7\./);
  assert.equal(ts, manifest.dependencies.typescript);
  return ts;
}

async function browserTest(app, label) {
  const { preview } = await import('vite');
  const { webkit } = await import('playwright');
  // Serve only the emitted files. No source checkout aliases or dev transforms.
  const server = await preview({ root: app, configFile: false, build: { outDir: 'dist/web' },
    preview: { host: '127.0.0.1', port: 0, open: false } });
  let browser;
  try {
    browser = await webkit.launch();
    const page = await browser.newPage({ viewport: { width: 393, height: 852 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.setDefaultTimeout(12000);
    try {
      await page.goto('http://127.0.0.1:' + server.httpServer.address().port + '/');
      const text = value => page.getByText(value, { exact: true });
      const count = value => text('计数: ' + value + '（返回后保留）').waitFor();
      await count(0);
      await text('+1').click();
      await count(1);
      await text('打开详情页').click();
      await text('路由参数: {"source":"home","count":1}').waitFor();
      await text('返回').click();
      await count(1);
      await text('+1').click();
      await count(2);
      assert.deepEqual(errors, []);
    } catch (error) {
      await page.screenshot({ path: join(output, label + '-failure.png') }).catch(() => {});
      console.error(errors);
      throw error;
    }
  } finally {
    await browser?.close();
    await server.close();
  }
}

export function checkCandidate(dir) {
  return checkPair(dir, undefined);
}

function checkPair(dir, expectedProvider) {
  const report = json(join(dir, 'verification.json'));
  assert.equal(report.localProvider, expectedProvider, 'Unexpected local provider for this candidate');
  assert.equal(report.version, manifest.version);
  assert.equal(report.filename, 'anseronui-' + manifest.version + '.tgz');
  assert.equal(report.status, 'passed');
  for (const label of ['consumer', 'upgrade']) {
    assert.equal(report.scenarios[label]?.status, 'passed', label + ' missing or incomplete');
    assert.equal(report.scenarios[label].proof, 'verified');
  }
  assert.equal(integrity(join(dir, report.filename)), report.integrity, 'Candidate archive changed');
  return report.filename;
}

// npm omits the SDK lockfile when packing. Reuse its exact development
// provider in both clean installs, and keep these out of the release gate.
export function lockedProvider(entry, checkout = root) {
  if (!entry?.resolved?.startsWith('file:')) return;
  const file = resolve(checkout, entry.resolved.slice(5));
  assert.equal(integrity(file), entry.integrity, 'Local ts2lean archive differs from package-lock.json');
  return file;
}

async function verify(mode) {
  assert(['consumer', 'upgrade', 'release'].includes(mode));
  const localProvider = process.env.TS2LEAN_TARBALL
    ? resolve(process.env.TS2LEAN_TARBALL)
    : lockedProvider(json(join(root, 'package-lock.json')).packages['node_modules/ts2lean']);
  const artifact = join(output, localProvider ? 'local-' + mode : mode === 'release' ? 'candidate' : mode);
  const work = realpathSync(mkdtempSync(join(tmpdir(), 'anseronui-consumer-')));
  const report = { version: manifest.version, status: 'running', scenarios: {} };
  if (localProvider) report.localProvider = integrity(localProvider);
  const save = () => writeFileSync(join(artifact, 'verification.json'), JSON.stringify(report, null, 2) + '\n');
  const env = consumerEnv(process.env);
  env.npm_config_prefer_offline = 'true';
  const leanBin = join(root, '.verification/lean/bin');
  env.ELAN_TOOLCHAIN = readFileSync(join(root, 'formal/lean-toolchain'), 'utf8').trim();
  if (existsSync(join(leanBin, 'lean'))) env.PATH = leanBin + delimiter + env.PATH;
  const npm = (cwd, ...args) => command('npm', args, { cwd, env, timeout: 10 * 60_000 });
  const metadata = (cwd, ...args) => JSON.parse(execFileSync('npm', [...args, '--json'], {
    cwd, env, encoding: 'utf8', maxBuffer: 12 * 1024 * 1024, timeout: 180000,
  }));
  try {
    assert(!inside(root, work), 'Choose a temporary directory outside the repository');
    rmSync(artifact, { recursive: true, force: true });
    mkdirSync(artifact, { recursive: true });
    console.log('Packing ' + manifest.name + '@' + manifest.version);
    const [pack] = metadata(root, 'pack', '--dry-run=false', '--pack-destination', work);
    assert.equal(pack.name, 'anseronui');
    assert.equal(pack.version, manifest.version);
    const tarball = join(work, pack.filename);
    assert.equal(integrity(tarball), pack.integrity);
    Object.assign(report, { filename: pack.filename, integrity: pack.integrity });
    const install = async dir => {
      await npm(dir, 'install', '--save-exact', tarball, ...(localProvider ? [localProvider] : []));
      if (localProvider) {
        const pkg = join(dir, 'node_modules/anseronui/package.json');
        assert.equal(realpathSync(createRequire(pkg).resolve('ts2lean/package.json')), join(dir,'node_modules/ts2lean/package.json'));
        const entry = json(join(dir,'package-lock.json')).packages['node_modules/ts2lean'];
        assert.equal(entry.integrity, report.localProvider);
        assert.match(entry.resolved, /^file:/);
      }
    };
    save();
    for (const label of mode === 'release' ? ['consumer', 'upgrade'] : [mode]) {
      const upgrade = label === 'upgrade';
      const scenario = report.scenarios[label] = { status: 'running', proof: 'not-run' };
      const step = name => { scenario.step = name; save(); console.log('[' + label + '] ' + name); };
      const cli = join(work, label + '-cli');
      const app = join(work, label + '-app');
      mkdirSync(cli);
      writeFileSync(join(cli, 'package.json'), '{"name":"cli-user","private":true}\n');
      step('install CLI');
      const version = upgrade ? metadata(cli, 'view', 'anseronui@latest', 'version', '--prefer-online') : pack.version;
      assert.match(version, /^\d+\.\d+\.\d+(?:-[\w.-]+)?$/);
      scenario.from = version;
      if (upgrade) await npm(cli, 'install', '--save-exact', 'anseronui@' + version);
      else await install(cli);
      if (!upgrade) checkInstallation(cli, pack);
      step('create app');
      const bin = join(cli, 'node_modules/.bin/anseronui');
      assert.equal(execFileSync(bin, ['version'], { cwd: cli, env, encoding: 'utf8' }).trim(), version);
      await command(bin, ['create', app], { cwd: cli, env });
      assert.equal(json(join(app, 'package.json')).dependencies.anseronui, version);
      const home = join(app, 'src/pages/home.tsx');
      const original = readFileSync(home, 'utf8');
      const nativeEntry = 'platforms/android/app/src/main/java/MainActivity.kt';
      const activity = join(app, nativeEntry);
      const customized = readFileSync(activity, 'utf8') + '\n// app-specific native integration\n';
      const renderer = 'packages/render-ios/Sources/AnseronUIRenderIOS/Renderer.swift';
      const localRenderer = join(app, '.anseronui/sdk', renderer);
      const patch = '\n// local renderer patch\n';
      if (upgrade) {
        writeFileSync(activity, customized);
        step('install and stage previous SDK');
        await npm(app, 'install');
        assert.equal(json(join(app, 'node_modules/anseronui/package.json')).version, version);
        await npm(app, 'run', 'build:web');
        assert(existsSync(join(app, '.anseronui/sdk/.sdk-fingerprint')));
        writeFileSync(localRenderer, patch, { flag: 'a' });
        rmSync(join(app, 'dist/web'), { recursive: true, force: true });
      }
      step('install candidate');
      await install(app);
      scenario.typescript = checkInstallation(app, pack);
      step('preview and migrate standalone hosts');
      const migrate = (...flags) => JSON.parse(execFileSync(join(app, 'node_modules/.bin/anseronui'),
        ['upgrade', '--json', ...flags], { cwd: app, env, encoding: 'utf8' }));
      const preview = migrate('--dry-run');
      const applied = migrate();
      assert.deepEqual(applied.files, preview.files);
      if (upgrade) {
        assert.equal(applied.files.find(file => file.path === nativeEntry).action, 'review');
        assert.match(readFileSync(join(applied.directory, 'suggested', nativeEntry), 'utf8'), /AnseronUIActivity/);
        if (version === '0.3.1') {
          assert.match(readFileSync(join(app, 'platforms/ios/App.swift'), 'utf8'), /AnseronUISceneDelegate/);
          assert.match(readFileSync(join(app, 'web/main.ts'), 'utf8'), /mountBrowserApp/);
        }
      } else assert(applied.files.every(file => file.action === 'current'));
      assert(!migrate('--dry-run').files.some(file => file.action === 'update'));
      for (const task of ['setup', 'typecheck', 'check']) {
        step(task);
        await npm(app, 'run', task);
      }
      if (upgrade) {
        assert.equal(readFileSync(activity, 'utf8'), customized);
        const backups = readdirSync(join(app, '.anseronui')).filter(name => name.startsWith('native-backup-'));
        assert.equal(backups.length, 1);
        assert(readFileSync(join(app, '.anseronui', backups[0], renderer), 'utf8').endsWith(patch));
        assert(!readFileSync(localRenderer, 'utf8').includes(patch));
      }
      // 0.1.7 predates flow scripts and test IDs. Exercise its unchanged pages
      // through the installed CLI and use visible text for browser interactions.
      const legacy = upgrade && version === '0.1.7';
      const flow = join(work, 'upgrade.flow.json');
      if (legacy) writeFileSync(flow, JSON.stringify({ page: 'home', steps: [
        { expect: { route: 'home' } }, { resize: { width: 852, height: 393 } },
        { hide: {} }, { show: {} }, { expect: { route: 'home' } },
      ] }));
      const invoke = (task, ...args) => legacy
        ? metadata(app, 'exec', '--offline', '--', 'anseronui', task, ...args)
        : metadata(app, 'run', '--silent', task, '--', ...args);
      for (const task of ['simulate', 'verify']) {
        step(task);
        const result = invoke(task, ...legacy ? [flow] : []);
        assert(result.ok && result.results.some(r => r.route === 'home' && r.trace.length > 0));
        scenario[task] = result.results.length;
      }
      assert.equal(json(join(app, '.anseronui/sdk/package.json')).version, pack.version);
      const compiler = join(app, '.anseronui/sdk/internal/toolchain/scriptc/packages/compiler');
      assert(existsSync(join(compiler, 'dist/index.js')));
      assert.equal(json(join(compiler, 'node_modules/typescript/package.json')).version, scenario.typescript);
      assert.equal(json(join(compiler, 'node_modules/tsc-ts/package.json')).version, json(join(compiler, 'package.json')).dependencies['tsc-ts']);
      for (const name of ['typescript-7.1', 'typescript5']) {
        assert(!existsSync(join(compiler, 'node_modules', name)), `SDK installed test dependency ${name}`);
      }
      assert.equal(readFileSync(home, 'utf8'), original);
      if (mode === 'release') {
        step('prove');
        const proof = invoke(upgrade ? 'prove' : 'prove:ci', '--framework');
        if (!upgrade) {
          const coverage = proof.coverage.business.contracts;
          assert.deepEqual([coverage.total, coverage.verified, coverage.percent, coverage.passed], [1,1,100,true]);
          assert.equal(proof.contracts.targets[0].id, 'counter.increment');
          scenario.businessCoverage = coverage;
          assert.deepEqual(invoke('contracts:write').contracts.written, []);
          assert.deepEqual(invoke('contracts:draft').contracts.draft, json(join(app,'business.contracts.json')));
          step('translation certificate');
          writeFileSync(join(app, 'amount.ts'), 'export function twice(x: bigint) { return x + x }');
          writeFileSync(join(app, 'billing.ts'), [
            "import {twice as double} from './amount.js';",
            '/** @prove r => r === x + x */',
            'export function charge(x: bigint) { return double(x) }',
          ].join('\n'));
          const certificate = invoke('prove:certify', '--file', 'billing.ts');
          assert(certificate.ok && certificate.proofs.length === 1);
          const evidence = certificate.proofs[0].ts2lean;
          assert(evidence.certificate.kernelChecked && evidence.certificate.functions.length === 2);
          assert(existsSync(join(app, evidence.leanModule)));
          scenario.certificates = certificate.proofs.length;
        }
        assert(proof.ok && proof.proofs.every(p => p.status === 'verified'));
        assert.equal(proof.framework.status, 'verified');
        assert.deepEqual(proof.extensions.map(x => [x.id, x.status]), [
          ['anseronui.framework', 'verified'], ['anseronui.application', 'verified'],
        ]);
        scenario.extensionProvider = proof.extensions[0].provider;
        scenario.extensionProviderVersion = proof.extensions[0].providerVersion;
        assert.equal(proof.framework.nativeResources.contracts.length, 11);
        scenario.tsxProofs = proof.proofs.filter(p => p.kind === 'tsx').length;
        assert(scenario.tsxProofs > 0);
        if (!legacy) {
          const increment = proof.proofs.find(p => p.name === 'increment');
          assert.equal(increment.ts2lean.status, 'verified');
          assert.equal(increment.ts2lean.version, manifest.dependencies.ts2lean);
        }
        step('resource ownership');
        const resourceFile = join(app, 'ownership.ts');
        writeFileSync(resourceFile, [
          'import { useEffect, useTimers } from "anseronui/ui";',
          '/** @capacity 4 */',
          'const cache: string[] = [];',
          'export function insert(x:string){ if (cache.length < 4) cache.push(x); }',
          'export function useTick() { const timers = useTimers();',
          '  useEffect(() => { const id = timers.setTimeout(() => {}, 100); return () => timers.clearTimeout(id); }, []);',
          '}',
        ].join('\n'));
        const resources = invoke('prove', '--memory', '--strict', '--file', resourceFile);
        assert(resources.ok && resources.coverage.resources.complete);
        assert(resources.extensions.some(x => x.id === 'anseronui.ownership' && x.status === 'verified'));
        for (const extension of [...proof.extensions, ...resources.extensions]) {
          assert.equal(extension.backend, 'defineRules');
          assert.equal(extension.provider, 'ts2lean');
          assert.equal(extension.providerVersion, manifest.dependencies.ts2lean);
        }
        assert.equal(resources.coverage.resources.verified, 2);
        scenario.resourceProofs = resources.coverage.resources.checked;
        scenario.proofs = proof.proofs.length;
        scenario.proof = 'verified';
      }
      step('build:web');
      await npm(app, 'run', 'build:web');
      step('WebKit counter, navigation and state retention');
      await browserTest(app, label);
      if (!upgrade) {
        // Exercise the packed component through the installed CLI and generated
        // host, with no checkout aliases or manual native factory registration.
        step('npm native switch: props, events, ref and disposal');
        const example = join(root, 'examples/native-switch');
        const [component] = metadata(example, 'pack', '--ignore-scripts', '--pack-destination', work);
        await npm(app, 'install', '--offline', '--ignore-scripts', join(work, component.filename));
        writeFileSync(home, readFileSync(join(example, 'test/home.tsx.fixture')));
        await npm(app, 'run', 'check');
        await npm(app, 'run', 'typecheck');
        await npm(app, 'run', 'build:web');
        await command(process.execPath, [join(example, 'test/web.mjs'), app], { cwd: app, env });
        scenario.nativeSwitch = 'passed';
      }
      scenario.status = 'passed';
      save();
    }
    assert.equal(integrity(tarball), pack.integrity);
    writeFileSync(join(artifact, pack.filename), readFileSync(tarball));
    report.status = 'passed';
    save();
    if (mode === 'release') checkPair(artifact, localProvider ? integrity(localProvider) : undefined);
    console.log('Verified ' + pack.filename + ' ' + pack.integrity);
  } catch (error) {
    report.status = 'failed';
    for (const s of Object.values(report.scenarios)) if (s.status === 'running') s.status = 'failed';
    if (existsSync(artifact)) save();
    throw error;
  } finally { rmSync(work, { recursive: true, force: true }); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === 'check-archive') console.log(checkCandidate(resolve(process.argv[3])));
  else await verify(process.argv[2] ?? 'release');
}
