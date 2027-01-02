export const desktopCoreTargets = Object.freeze({
  'linux-x64': Object.freeze({
    triple: 'x86_64-linux-gnu',
    bridgeTriple: 'x86_64-linux-gnu',
    platform: 'linux', arch: 'x64', libc: 'glibc', minimumGlibc: '2.34',
  }),
  'windows-x64': Object.freeze({
    triple: 'x86_64-windows-gnu',
    bridgeTriple: 'x86_64-windows-gnu',
    platform: 'windows', arch: 'x64', abi: 'gnu', minimumOs: 'Windows 10',
  }),
});
