import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { readFileSync, writeFileSync, mkdirSync, copyFileSync, readdirSync } from 'node:fs';
import { androidABI } from './android-abi.mjs';
import { buildHarmony } from './harmony-app.mjs';
import { buildMacOS, requireMacOS } from './macos-app.mjs';
import { buildLinux } from './linux-app.mjs';
import { buildWindows } from './windows-app.mjs';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { generateAppIcons, integrateIOSIcons, integrateAndroidIcons } from './app-icons.mjs';
import { iosBenchmarkSettings } from './ios-benchmark.mjs';
process.chdir(fileURLToPath(new URL('../', import.meta.url)));
function run(command,args,env=process.env) { const r=spawnSync(command,args,{stdio:'inherit',env}); if(r.error)throw r.error; if(r.status!==0)process.exit(r.status??1); }
const target = process.argv[2];
const benchmarkSettings = iosBenchmarkSettings(process.argv.slice(3), target);
const release = process.env.ANSERONUI_RELEASE_BUILD === '1';
// Every ordinary platform build is a Debug build, including Web. Release is
// the sole mode that omits the instrumentation and its generated code.
process.env.ANSERONUI_DEBUG_BUILD = release ? '0' : '1';
const signed = process.env.ANSERONUI_SIGNED_BUILD === '1';
const config = process.env.ANSERONUI_CONFIG;
const coreArgs = config ? [config] : [];
const appConfig = config ? JSON.parse(readFileSync(config, 'utf8')) : null;
const iconConfig = appConfig ?? JSON.parse(readFileSync('anseronui.config.json', 'utf8'));
if (signed && (target === 'ios' || target === 'ios-device') && !process.env.ANSERONUI_IOS_TEAM_ID) throw new Error('Set ANSERONUI_IOS_TEAM_ID to create a signed iOS distribution IPA.');
if (signed && target === 'android' && !['ANSERONUI_ANDROID_KEYSTORE','ANSERONUI_ANDROID_STORE_PASSWORD','ANSERONUI_ANDROID_KEY_ALIAS','ANSERONUI_ANDROID_KEY_PASSWORD'].every(name => process.env[name])) throw new Error('Set ANSERONUI_ANDROID_KEYSTORE, ANSERONUI_ANDROID_STORE_PASSWORD, ANSERONUI_ANDROID_KEY_ALIAS, and ANSERONUI_ANDROID_KEY_PASSWORD to create signed Android artifacts.');
if (signed && target === 'macos' && !process.env.ANSERONUI_MACOS_SIGN_IDENTITY) throw new Error('Set ANSERONUI_MACOS_SIGN_IDENTITY to a Developer ID Application certificate for signed distribution.');
if (target === 'harmony') {
  run(process.execPath,['scripts/build-core.mjs','harmony',...coreArgs]);
  buildHarmony({framework:process.cwd(),app:process.cwd(),config:iconConfig,core:join(process.cwd(),'.verification/core-harmony'),release,requireSignature:signed});
} else if (target === 'macos') {
  requireMacOS();
  run(process.execPath,['scripts/build-core.mjs','macos-arm64',...coreArgs]);
  buildMacOS({framework:process.cwd(),app:process.cwd(),config:appConfig ?? JSON.parse(readFileSync('anseronui.config.json','utf8')),core:join(process.cwd(),'.verification/core-macos-arm64'),release,requireSignature:signed});
} else if (target === 'linux') {
  run(process.execPath,['scripts/build-core.mjs','linux-x64',...coreArgs]);
  buildLinux({framework:process.cwd(),app:process.cwd(),config:iconConfig,core:join(process.cwd(),'.verification/core-linux-x64')});
} else if (target === 'windows') {
  run(process.execPath,['scripts/build-core.mjs','windows-x64',...coreArgs]);
  buildWindows({framework:process.cwd(),app:process.cwd(),config:iconConfig,core:join(process.cwd(),'.verification/core-windows-x64')});
} else if (target === 'ios' || target === 'ios-device') {
  run(process.execPath,['scripts/build-core.mjs',target==='ios'?'ios-simulator':'ios-device', ...coreArgs]);
  run('python3',['scripts/generate-ios-project.py']);
  integrateIOSIcons(process.cwd(), generateAppIcons(process.cwd(), iconConfig, target), {
    projectFile: 'examples/native/ios/AnseronUIDemo.xcodeproj/project.pbxproj', targetName: 'AnseronUIDemo',
  });
  if (release) {
    const archive = '.verification/ios-release/AnseronUIDemo.xcarchive';
    const team = process.env.ANSERONUI_IOS_TEAM_ID;
    if (signed && !team) throw new Error('Set ANSERONUI_IOS_TEAM_ID to create a signed iOS distribution IPA.');
    const exportMethod = process.env.ANSERONUI_IOS_EXPORT_METHOD ?? 'app-store-connect';
    if (!['app-store-connect', 'ad-hoc', 'development', 'enterprise'].includes(exportMethod)) throw new Error('ANSERONUI_IOS_EXPORT_METHOD must be app-store-connect, ad-hoc, development, or enterprise.');
    const args = ['-project','examples/native/ios/AnseronUIDemo.xcodeproj','-scheme','AnseronUIDemo','-configuration','Release','-sdk','iphoneos','-derivedDataPath','.verification/ios-release/DerivedData','-archivePath',archive,'ARCHS=arm64'];
    if (team) args.push(`DEVELOPMENT_TEAM=${team}`,'CODE_SIGN_STYLE=Automatic','CODE_SIGNING_ALLOWED=YES','-allowProvisioningUpdates');
    else args.push('CODE_SIGNING_ALLOWED=NO');
    args.push(...benchmarkSettings, 'archive'); run('xcodebuild',args);
    if (team) {
      const exportPath = '.verification/ios-release/export';
      mkdirSync(exportPath, { recursive: true });
      const escapedTeam = team.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
      writeFileSync('.verification/ios-release/ExportOptions.plist', `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict><key>method</key><string>${exportMethod}</string><key>teamID</key><string>${escapedTeam}</string><key>signingStyle</key><string>automatic</string></dict></plist>\n`);
      run('xcodebuild',['-exportArchive','-archivePath',archive,'-exportPath',exportPath,'-exportOptionsPlist','.verification/ios-release/ExportOptions.plist','-allowProvisioningUpdates']);
    }
  } else run('xcodebuild',['-project','examples/native/ios/AnseronUIDemo.xcodeproj','-scheme','AnseronUIDemo','-configuration','Debug','-sdk',target==='ios'?'iphonesimulator':'iphoneos','-derivedDataPath',`.verification/${target==='ios'?'ios-app':'ios-device-app'}`,...(target === 'ios' ? ['CODE_SIGNING_ALLOWED=YES', 'CODE_SIGN_IDENTITY=-'] : ['CODE_SIGNING_ALLOWED=NO']),'ARCHS=arm64',...benchmarkSettings,'build']);
} else if (target === 'android') {
  const { abi } = androidABI();
  run(process.execPath,['scripts/build-core.mjs','android', ...coreArgs]);
  generateAppIcons(process.cwd(), iconConfig, 'android', { androidProjectDir: 'examples/native/android' });
  integrateAndroidIcons(process.cwd(), { projectDir: 'examples/native/android' });
  const env={...process.env};
  env.ANDROID_HOME ??= env.ANDROID_SDK_ROOT ?? join(homedir(),process.platform==='darwin'?'Library/Android/sdk':'Android/Sdk');
  if (!env.JAVA_HOME && process.platform==='darwin') {
    const java=spawnSync('/usr/libexec/java_home',['-v','17'],{encoding:'utf8'});
    if(java.status===0)env.JAVA_HOME=java.stdout.trim();
  }
  if (release) {
    if (signed && !['ANSERONUI_ANDROID_KEYSTORE','ANSERONUI_ANDROID_STORE_PASSWORD','ANSERONUI_ANDROID_KEY_ALIAS','ANSERONUI_ANDROID_KEY_PASSWORD'].every(name => process.env[name])) throw new Error('Set ANSERONUI_ANDROID_KEYSTORE, ANSERONUI_ANDROID_STORE_PASSWORD, ANSERONUI_ANDROID_KEY_ALIAS, and ANSERONUI_ANDROID_KEY_PASSWORD to create signed Android artifacts.');
    env.ANDROID_NDK_ROOT ??= join(env.ANDROID_HOME, 'ndk', readdirSync(join(env.ANDROID_HOME, 'ndk')).sort((a,b)=>b.localeCompare(a,undefined,{numeric:true}))[0]);
    const prebuilt = join(env.ANDROID_NDK_ROOT, 'toolchains/llvm/prebuilt');
    const host = readdirSync(prebuilt).find(name => name.startsWith(process.platform === 'darwin' ? 'darwin' : 'linux'));
    if (!host) throw new Error(`No Android NDK toolchain found in ${prebuilt}`);
    const objcopy = join(prebuilt, host, 'bin/llvm-objcopy');
    const library = `.verification/android-jni/${abi}/libanseronui.so`;
    const symbols = `.verification/android-symbols/${abi}`;
    mkdirSync(symbols, { recursive: true });
    mkdirSync(`.verification/android-jni/${abi}`, { recursive: true });
    copyFileSync(`packages/render-android/src/main/jniLibs/${abi}/libanseronui.so`, library);
    run(objcopy, ['--only-keep-debug', library, join(symbols, 'libanseronui.so.dbg')], env);
    run(objcopy, ['--strip-debug', library], env);
    run(objcopy, ['--add-gnu-debuglink=' + join(symbols, 'libanseronui.so.dbg'), library], env);
  }
  run('examples/native/android/gradlew',['-p','examples/native/android',`-PanseronuiAbi=${abi}`,...(release?[':app:assembleRelease',':app:bundleRelease']:[':app:assembleDebug']),'--console=plain'],env);
} else if (target === 'web') {
  // Web uses the JavaScript reference runtime by default. Wasm remains
  // available through the explicit `build:core:wasm` target for deployments
  // that opt into it, but the ordinary Web app build must not emit Core Wasm.
  // The framework repository has a checked-in demo Vite host. Standalone
  // projects must still point at their own host config instead of silently
  // building the framework demo.
  if (config && resolve(config) !== resolve('anseronui.config.json') && !appConfig?.web?.viteConfig) throw new Error('Configured app must provide web.viteConfig before building a Web host');
  run(process.execPath,['node_modules/vite/bin/vite.js','build','--config', appConfig?.web?.viteConfig ?? 'examples/native/web/vite.config.ts']);
} else throw new Error('Expected ios, ios-device, android, macos, linux, windows, or web');
