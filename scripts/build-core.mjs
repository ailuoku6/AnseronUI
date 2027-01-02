import { debugBuildOptions } from '../packages/devtools/instrumentation/index.mjs';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, copyFileSync, writeFileSync, chmodSync, readFileSync, rmSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { coreFingerprint, frameworkFingerprint, businessFingerprint } from './core-inputs.mjs';
import { createHash } from 'node:crypto';
import { androidABI, androidTargetIdentity } from './android-abi.mjs';
import { desktopCoreTargets } from './native-targets.mjs';
const root = fileURLToPath(new URL('../', import.meta.url));
process.chdir(root);
const rawArgs = process.argv.slice(2);
const frameworkOnly = rawArgs.includes('--framework-only');
const businessOnly = rawArgs.includes('--business-only');
if (frameworkOnly && businessOnly) throw new Error('Choose one build mode');
const args = rawArgs.filter(arg => !['--framework-only','--business-only'].includes(arg));
if (args.length > 2 || args.some(arg => arg.startsWith('--'))) throw new Error('Expected target [config] [--framework-only|--business-only]');
const target = args[0] ?? 'native';
const configPath = args[1] ?? process.env.ANSERONUI_CONFIG;
const android = target === 'android' ? androidABI() : null;
const targets = { native:'', 'macos-arm64':'', 'ios-simulator':'aarch64-apple-ios-simulator', 'ios-device':'aarch64-apple-ios', android:android?.target, harmony:'aarch64-linux-ohos', wasm:'wasm32-wasi', ...Object.fromEntries(Object.entries(desktopCoreTargets).map(([name, target]) => [name, target.triple])) };
if (target === 'macos-arm64' && (process.platform !== 'darwin' || process.arch !== 'arm64')) throw new Error('macOS currently requires an Apple Silicon Mac and Xcode.');
if (!(target in targets)) throw new Error(`Unknown target ${target}: ${Object.keys(targets).join(', ')}`);
function run(command, args, env = process.env) {
  const result = spawnSync(command, args, {stdio:'inherit', env});
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
function output(command, args) {
  const result = spawnSync(command, args, {encoding:'utf8'});
  if (result.status !== 0) throw new Error(result.stderr || `Missing ${command}`);
  return result.stdout.trim();
}
if (!existsSync('internal/toolchain/scriptc/packages/compiler/dist/index.js')) throw new Error('Run npm run prepare:compiler first');

const env = {...process.env, SCRIPTC_TARGET:targets[target], SCRIPTC_CC:['native','macos-arm64'].includes(target) ? 'clang' : 'zigcc', ZIG_GLOBAL_CACHE_DIR:resolve('.verification/zig-cache'), ZIG_LOCAL_CACHE_DIR:resolve('.verification/zig-local-cache')};
// Use the selected Xcode SDK rather than inheriting a Homebrew clang config with a stale sysroot.
if (['native','macos-arm64'].includes(target) && process.platform === 'darwin') {
  const compiler = output('xcrun',['--find','clang']);
  const sdk = output('xcrun',['--sdk','macosx','--show-sdk-path']);
  const bin = resolve('.verification/host-tools'); mkdirSync(bin,{recursive:true});
  const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
  writeFileSync(join(bin,'clang'), `#!/bin/sh\nexec ${quote(compiler)} -isysroot ${quote(sdk)} ${target === 'macos-arm64' ? '-arch arm64 -mmacosx-version-min=14.0' : ''} "$@"\n`); chmodSync(join(bin,'clang'),0o755);
  env.PATH = `${bin}:${env.PATH}`;
}
if (target === 'android') {
  if (android.abi === 'x86_64') env.SCRIPTC_ANDROID_LLVM_CLANG = process.env.ANSERONUI_ANDROID_LLVM_CLANG ?? (process.platform === 'darwin' ? '/opt/homebrew/opt/llvm/bin/clang' : 'clang-22');
  const sdk = env.ANDROID_HOME ?? env.ANDROID_SDK_ROOT ?? join(homedir(), process.platform === 'darwin' ? 'Library/Android/sdk' : 'Android/Sdk');
  const ndks = join(sdk,'ndk');
  env.ANDROID_NDK_ROOT ??= join(ndks, readdirSync(ndks).sort((a,b)=>b.localeCompare(a,undefined,{numeric:true}))[0]);
}
const harmonySDK = process.env.HARMONY_NATIVE_SDK ?? '/Applications/DevEco-Studio.app/Contents/sdk/default/openharmony/native';
const targetIdentity = target === 'harmony' ? {platform:'harmony', arch:'arm64', minimumApi:21, sdk:JSON.parse(readFileSync(join(harmonySDK,'oh-uni-package.json'),'utf8')), compiler:output(join(harmonySDK,'llvm/bin/clang'),['--version']), llvm:output(process.env.HARMONY_LLVM_CLANG ?? '/opt/homebrew/opt/llvm/bin/clang',['--version'])} : target === 'macos-arm64' ? { platform: 'macos', arch: 'arm64', deploymentTarget: '14.0', sdk: output('xcrun',['--sdk','macosx','--show-sdk-version']), xcode: output('xcodebuild',['-version']), compiler: output('xcrun',['clang','--version']) } : target === 'android' ? { ...androidTargetIdentity(env), ...(android.abi === 'x86_64' ? { llvm: output(env.SCRIPTC_ANDROID_LLVM_CLANG, ['--version']) } : {}) } : desktopCoreTargets[target] ? { ...desktopCoreTargets[target], zigVersion: output('zig',['version']) } : null;
const devtools = debugBuildOptions(target);
const configuration = configPath ?? 'anseronui.config.json';
const destination = resolve('.verification/core-' + target);
mkdirSync(destination, {recursive:true});
if (!frameworkOnly) rmSync(join(destination, 'manifest.json'), { force: true });
const digest = file => createHash('sha256').update(readFileSync(file)).digest('hex');
const artifactName = target === 'wasm' ? 'entry.wasm' : 'entry.lib.a';
const artifacts = {};
const fingerprints = { framework: frameworkFingerprint(root), business: businessFingerprint(root, configuration) };
const sourceFingerprint = coreFingerprint(root, configuration);
for (const kind of (frameworkOnly ? ['framework'] : ['framework', 'business'])) {
  const directory = resolve('.verification/' + kind + '-' + target);
  const artifact = join(directory, artifactName);
  const stamp = join(directory, 'manifest.json');
  let cached = false;
  try {
    const manifest = JSON.parse(readFileSync(stamp, 'utf8'));
    cached = JSON.stringify(manifest.devtools ?? null) === JSON.stringify(devtools) && JSON.stringify(manifest.targetIdentity ?? null) === JSON.stringify(targetIdentity) && manifest.kind === kind && manifest.target === target && manifest.abiVersion === 3 &&
      manifest.sourceFingerprint === fingerprints[kind] && manifest.artifactSha256 === digest(artifact);
  } catch {}
  if (cached) console.log(`Reusing ${kind}: ${artifact}`);
  else {
    if (businessOnly && kind === 'framework') throw new Error('Framework Core missing or stale; run build:framework for this target first');
    mkdirSync(directory, { recursive:true });
    rmSync(stamp, {force:true});
    console.log(`Compiling ${kind}: ${target}`);
    run(process.execPath, ['--import','tsx','scripts/stage-core.mjs', configuration, kind, target]);
    run(process.execPath, [target === 'harmony' ? 'scripts/harmony-library.mjs' : 'internal/toolchain/build-library.mjs', `.verification/source-${target}/${kind}/profile${target==='wasm'?'-wasm':''}.json`, directory], env);
    const after = kind === 'framework' ? frameworkFingerprint(root) : businessFingerprint(root, configuration);
    if (after !== fingerprints[kind]) throw new Error(`${kind} sources changed during compilation`);
    writeFileSync(stamp, JSON.stringify({kind,target,targetIdentity,devtools,abiVersion:3,sourceFingerprint:after,artifactSha256:digest(artifact)},null,2)+'\n');
  }
  artifacts[kind] = artifact;
}
if (frameworkOnly) { console.log(`Framework Core ready: ${artifacts.framework}`); process.exit(0); }
if (target === 'wasm') {
  copyFileSync(artifacts.business, join(destination,'entry.wasm'));
  copyFileSync(artifacts.framework, join(destination,'framework.wasm'));
} else {
  const object = join(destination, 'split_bridge.o');
  let compiler = 'clang', compileFlags = [];
  let archiver = 'ar';
  if (target.startsWith('ios-')) {
    const sdkName = target === 'ios-device' ? 'iphoneos' : 'iphonesimulator';
    compiler = output('xcrun', ['--sdk',sdkName,'--find','clang']);
    compileFlags = ['-isysroot',output('xcrun',['--sdk',sdkName,'--show-sdk-path']),'-target',target === 'ios-device' ? 'arm64-apple-ios15.0' : 'arm64-apple-ios15.0-simulator'];
  } else if (target === 'harmony') {
    compiler = join(harmonySDK,'llvm/bin/clang');
    archiver = join(harmonySDK,'llvm/bin/llvm-ar');
    compileFlags = ['--target=aarch64-linux-ohos', '--sysroot='+join(harmonySDK,'sysroot')];
  } else if (target === 'android') {
    const prebuilt = join(env.ANDROID_NDK_ROOT,'toolchains/llvm/prebuilt');
    const host = readdirSync(prebuilt).find(name=>name.startsWith(process.platform==='darwin'?'darwin':'linux'));
    if (!host) throw new Error('No NDK toolchain for this host');
    compiler = join(prebuilt,host,'bin',android.clang);
    archiver = join(prebuilt,host,'bin/llvm-ar');
  } else if (target === 'linux-x64') {
    compileFlags = ['-target',desktopCoreTargets[target].bridgeTriple];
    compiler = 'zig';
    archiver = 'zig';
  } else if (target === 'windows-x64') {
    compileFlags = ['-target',desktopCoreTargets[target].bridgeTriple];
    compiler = 'zig';
    archiver = 'zig';
  }
  const compilerArgs = compiler === 'zig' ? ['cc', ...compileFlags] : compileFlags;
  run(compiler, [...compilerArgs,'-fPIC','-I','packages/core/native/include','-c','packages/core/native/split_bridge.c','-o',object],env);
  const combined = join(destination,'entry.lib.a');
  rmSync(combined,{force:true});
  if (process.platform === 'darwin' && !['android','harmony','linux-x64','windows-x64'].includes(target)) {
    run('xcrun',['libtool','-static','-o',combined,object,artifacts.framework,artifacts.business],env);
  } else {
    // MRI adds archive members rather than embedding nested archive files.
    const script = `CREATE ${combined}\nADDMOD ${object}\nADDLIB ${artifacts.framework}\nADDLIB ${artifacts.business}\nSAVE\nEND\n`;
    const result = spawnSync(archiver, archiver === 'zig' ? ['ar','-M'] : ['-M'],{input:script,encoding:'utf8',env});
    if(result.status !== 0) throw new Error(result.stderr || 'Archive merge failed');
  }
}
if (sourceFingerprint !== coreFingerprint(root, configuration)) throw new Error('Sources changed during build; rebuild');
const config = JSON.parse(readFileSync(configuration,'utf8'));
const manifest = {buildId:config.buildId,target,targetIdentity,devtools,protocolMajor:2,runtimeEpoch:1,abiVersion:3,format:'split-v1',
  pages:config.pages.map(page=>({...page,name:page.name??page.source.split('/').slice(-2,-1)[0]})),
  configPath:configuration,sourceFingerprint,frameworkFingerprint:fingerprints.framework,businessFingerprint:fingerprints.business,
  frameworkSha256:digest(artifacts.framework),businessSha256:digest(artifacts.business)};

if (target === 'wasm') {
  const config = JSON.parse(readFileSync(resolve(configPath ?? 'anseronui.config.json'), 'utf8'));
  const publicDir = config.web?.publicDir ? resolve(config.web.publicDir) : resolve('examples/native/web/public');
  mkdirSync(publicDir,{recursive:true});
  if (!config.web?.publicDir) {
    mkdirSync(join(publicDir,'assets'),{recursive:true});
    for (const name of readdirSync('examples/components/assets')) copyFileSync(join('examples/components/assets', name), join(publicDir,'assets', name));
  }
  copyFileSync(join(destination,'entry.wasm'),join(publicDir,'core.wasm'));
  copyFileSync(join(destination,'framework.wasm'),join(publicDir,'framework.wasm'));
  writeFileSync(join(publicDir,'core.manifest.json'),JSON.stringify(manifest,null,2)+'\n');
}
if (target === 'android') {
  const prebuilt = join(env.ANDROID_NDK_ROOT,'toolchains/llvm/prebuilt');
  const host = readdirSync(prebuilt).find(name=>name.startsWith(process.platform==='darwin'?'darwin':'linux'));
  if (!host) throw new Error('No NDK toolchain for this host');
  const clang = join(prebuilt,host,'bin',android.clang);
  const library = `packages/render-android/src/main/jniLibs/${android.abi}/libanseronui.so`;
  mkdirSync(resolve(library,'..'),{recursive:true});
  run(clang,['-shared','-fPIC','-I','packages/core/native/include','packages/core/native/transport.c','packages/render-android/src/main/cpp/transport_jni.c',join(destination,'entry.lib.a'),'-lm','-o',library],env);
  mkdirSync('examples/native/android/app/src/main/assets',{recursive:true});
  writeFileSync('examples/native/android/app/src/main/assets/core.manifest.json',JSON.stringify(manifest,null,2)+'\n');
}
if (target === 'ios-simulator' || target === 'ios-device') { mkdirSync('examples/native/ios', {recursive:true}); writeFileSync('examples/native/ios/core.manifest.json',JSON.stringify(manifest,null,2)+'\n'); }
if (target === 'native') run('clang',['-I','packages/core/native/include','packages/core/native/test/stdio.c',join(destination,'entry.lib.a'),'-lm','-o',join(destination,'probe')],env);
writeFileSync(join(destination,'manifest.json'),JSON.stringify(manifest,null,2)+'\n');
console.log(`Built ${target}: ${destination}`);
