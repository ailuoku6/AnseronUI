export const iosBenchmarkFlag = '--benchmark-virtual-list';

// Always clear the Xcode variable for ordinary builds, including after an
// instrumented build in the same DerivedData directory or an inherited env.
export function iosBenchmarkSettings(args, target = 'ios') {
  if (args.some(arg => arg !== iosBenchmarkFlag)) throw new Error(`Unknown iOS build/test option: ${args.join(' ')}`);
  const enabled = args.includes(iosBenchmarkFlag);
  if (enabled && !['ios', 'ios-device'].includes(target)) throw new Error(`${iosBenchmarkFlag} requires an iOS target`);
  return [`ANSERONUI_BENCHMARK=${enabled ? 'ANSERONUI_BENCHMARK' : ''}`];
}
