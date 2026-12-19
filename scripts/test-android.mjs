import { execFileSync } from 'node:child_process';
import {existsSync,readFileSync,readdirSync,statSync} from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { command, withHTTPFixture } from './testing/process.mjs';
import { androidJava17 } from './testing/android-java.mjs';
import { androidABI } from './android-abi.mjs';

process.chdir(fileURLToPath(new URL('../', import.meta.url)));
const sdk = process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT;
const adb = sdk ? join(sdk, 'platform-tools/adb') : 'adb';
const output = args => execFileSync(adb, args, { encoding: 'utf8' }).trim();
const devices = output(['devices']).split(/\r?\n/).slice(1).map(line => line.split(/\s+/)).filter(([, state]) => state === 'device').map(([serial]) => serial);
const device = process.env.ANDROID_SERIAL ?? (devices.length === 1 ? devices[0] : undefined);
if (!device || !devices.includes(device)) throw new Error('Connect one Android device/emulator, or set ANDROID_SERIAL.');
const { abi } = androidABI(process.env, output(['-s', device, 'shell', 'getprop', 'ro.product.cpu.abilist']));
const java = androidJava17();
const env = { ...process.env, ANDROID_SERIAL: device, JAVA_HOME: java, ANSERONUI_ANDROID_ABI: abi };
console.log(`Android instrumentation: ${device} (${abi})`);
await command('npm', ['run', 'build:android'], { env });
const start=Date.now();
const deviceRun = withHTTPFixture(async () => {
  await command(adb, ['-s', device, 'reverse', 'tcp:5174', 'tcp:5174']);
  try { await command('examples/native/android/gradlew', ['-p', 'examples/native/android', `-PanseronuiAbi=${abi}`, ':app:connectedDebugAndroidTest', '--console=plain', '--no-daemon'], { env }); }
  finally { await command(adb, ['-s', device, 'reverse', '--remove', 'tcp:5174']); }
});

const tests='examples/native/android/app/build/outputs/androidTest-results/connected';
const passed=name=>readdirSync(tests,{recursive:true}).some(f=>{
  const path=join(tests,f);
  return f.endsWith('.xml')&&statSync(path).mtimeMs>=start&&new RegExp(`<testcase[^>]*name="${name}"[^>]*(?:/>|>\\s*</testcase>)`).test(readFileSync(path,'utf8'));
});
// Retain evidence from the canvas test even if a different instrumentation test fails.
try {
  await deviceRun;
} finally {
  if (existsSync(tests) && passed('testNativeExtensions')) console.log('AnseronUIContract:canvas.frame');
}
if (!passed('testNativeExtensions')) throw Error('Missing successful Android canvas testcase');
if(!passed('testComponentContracts'))throw Error('Missing successful Android contract testcase');
// This single instrumentation method asserts this fixed set. New cases require an explicit assertion.
for (const id of ['view.resize','text.update','rich.spans','button.disabled','input.controlled','scroll.offset','image.load','video.mount','native.switch','date.controlled','list.jump','fragment.children']) console.log('AnseronUIContract:'+id);
