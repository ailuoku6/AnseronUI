import { iosBenchmarkFlag } from '../ios-benchmark.mjs';

const npm = (...names) => names.map(name => ['npm', 'run', name]);
const node = (...args) => [process.execPath, ...args];
function appleLinux(suite, source) {
  const out = `.verification/tests/${suite}`;
  const fixtures = 'scripts/testing/apple-linux';
  return [
    ['swiftc', '-swift-version', '5', '-module-cache-path', out + '/modules', source, fixtures + '/ProtocolTests.swift', '-o', out + '/protocol'],
    [out + '/protocol'],
    ['cc', '-std=c11', '-Wall', '-Wextra', '-Werror', '-I' + fixtures, '-Ipackages/core/native/include', fixtures + '/canvas.c', '-lcairo', '-lm', '-o', out + '/canvas'],
    [out + '/canvas', out + '/canvas.png'],
  ];
}
export const browserSuites = ['contracts','extensions', 'layout', 'styles', 'routing', 'accessibility', 'accessibility-demo', 'virtual-list', 'timers', 'text-measurement'];
// Optional browser checks for deployments that explicitly opt into Wasm.
export const wasmBrowserSuites = ['split', 'accessibility-wasm', 'virtual-list-wasm', 'text-measurement-wasm'];

// Each suite runs serially: Core builds share staging directories. CI runs
// suites in separate jobs/checkouts instead of racing those directories.
export const suites = {
  consumer: [node('scripts/testing/package-consumer.mjs', 'release')],
  formal: npm('test:formal','test:formal:replay'),
  unit: [...npm('typecheck:framework', 'typecheck:layout', 'test:framework', 'test:build', 'test:tooling', 'test:devtools', 'test:harmony', 'test:layout:upstream', 'test:package','test:mutation')],
  layout: [...npm('prepare:compiler', 'test:layout:wasm')],
  native: [...npm('prepare:compiler', 'build:core:native', 'test:core:native'), node('scripts/test-core-lifecycle.mjs'), ...npm('test:stacks'),
    node('scripts/build-core.mjs', 'native', 'internal/fixtures/fine-grained/config.json'), node('--import', 'tsx', 'scripts/test-fine-grained-aot.mjs', 'native')],
  'desktop-core': [...npm('prepare:compiler'), node('scripts/build-core.mjs', 'linux-x64'), node('scripts/build-core.mjs', 'windows-x64'), node('scripts/testing/desktop-core.mjs')],
  'desktop-linux-app': [...npm('prepare:compiler'), node('scripts/build-core.mjs', 'linux-x64', 'scripts/testing/fixtures/desktop-linux/config.json'), node('scripts/testing/desktop-linux-app.mjs')],
  'desktop-windows-app': [...npm('prepare:compiler'), node('scripts/build-core.mjs', 'windows-x64', 'scripts/testing/fixtures/desktop-linux/config.json'), node('scripts/testing/desktop-windows-app.mjs')],
  wasm: [...npm('prepare:compiler', 'build:core:wasm', 'test:core:wasm', 'test:devtools:wasm'),
    node('scripts/build-core.mjs', 'wasm', 'internal/fixtures/fine-grained/config.json'), node('--import', 'tsx', 'scripts/test-fine-grained-aot.mjs', 'wasm')],
  web: [...npm('build:web'), ...browserSuites.map(name => node('scripts/test-web-extensions.mjs', name))],
  'ios-linux': appleLinux('ios-linux', 'packages/render-ios/Sources/AnseronUIRenderIOS/Renderer.swift'),
  'macos-linux': appleLinux('macos-linux', 'packages/render-macos/Sources/AnseronUIRenderMacOS/Protocol.swift'),
  ios: [...npm('prepare:compiler'), node('--test', 'scripts/anseronui.test.mjs'), node('scripts/test-native-icons.mjs', 'ios'), node('scripts/test-ios.mjs')],
  macos: [...npm('prepare:compiler', 'test:macos'), ['.verification/macos-tests/integration', '--renderer-regressions'], ['.verification/macos-tests/integration', '--drag-regression'], ['.verification/macos-tests/integration', '--devtools-regression'], ['.verification/macos-tests/integration', '--text-measurement']],
  'android-build': [...npm('prepare:compiler'), node('scripts/test-native-icons.mjs', 'android'), ...npm('build:android'), ['examples/native/android/gradlew', '-p', 'examples/native/android', ':app:assembleDebugAndroidTest', '--console=plain', '--no-daemon']],
  android: [...npm('prepare:compiler'), node('scripts/test-android.mjs')],
  harmony: [...npm('prepare:compiler'), node('scripts/test-harmony-ci.mjs')],
  openharmony: [...npm('prepare:compiler'), node('scripts/test-openharmony.mjs')],
};

export function validateSuite(name, args = []) {
  if (!Object.hasOwn(suites, name)) throw new Error(`Unknown suite ${JSON.stringify(name)}. Choose: ${Object.keys(suites).join(', ')}`);
  if (args.length) {
    if (name !== 'ios' || args.length !== 1 || args[0] !== iosBenchmarkFlag) throw new Error(`Unsupported suite options: ${name} ${args.join(' ')}`);
    return suites.ios.map(step => step.includes('scripts/test-ios.mjs') ? [...step, iosBenchmarkFlag] : [...step]);
  }
  return suites[name];
}
