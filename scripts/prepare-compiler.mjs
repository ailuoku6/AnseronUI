import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, symlinkSync, readFileSync, readdirSync } from 'node:fs';
import { resolve, dirname, relative, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { toolchainHost } from './sdk-files.mjs';
const root=fileURLToPath(new URL('../',import.meta.url)); process.chdir(root);
const checkout=resolve('internal/toolchain/scriptc');
const vendor=JSON.parse(readFileSync(resolve('internal/toolchain/scriptc.vendor.json'),'utf8'));
function run(cmd,args,cwd=root,env=process.env) { const r=spawnSync(cmd,args,{cwd,stdio:'inherit',env}); if(r.error)throw r.error;if(r.status!==0)process.exit(r.status??1); }
if(!existsSync(join(checkout,'packages/compiler/src/index.ts')))throw new Error('Missing bundled scriptc sources; reinstall AnseronUI or restore internal/toolchain/scriptc.');
if(JSON.parse(readFileSync(join(checkout,'packages/compiler/package.json'),'utf8')).version!==vendor.version)throw new Error('Bundled compiler version does not match scriptc.vendor.json');
const compiler = join(checkout, 'packages/compiler');
const { dependencies } = JSON.parse(readFileSync(join(compiler, 'package.json'), 'utf8'));
function installed(name) {
  const path = join(compiler, 'node_modules', name, 'package.json');
  return existsSync(path) && JSON.parse(readFileSync(path, 'utf8')).version === dependencies[name];
}
if (!installed('typescript') || !installed('tsc-ts')) {
  // The installed SDK ships compiler sources without the upstream test suite.
  const installMode = process.env.ANSERONUI_SDK_WORKSPACE ? ['--prod'] : [];
  run(process.execPath,[resolve('node_modules/pnpm/bin/pnpm.cjs'),'install',...installMode,'--ignore-scripts','--filter','@scriptc/compiler...','--frozen-lockfile'],checkout,{...process.env,CI:'true'});
}
run(process.execPath,['scripts/prepare-tools.mjs']);
const helper=`llvm-${toolchainHost}`;
const version=JSON.parse(readFileSync(`node_modules/@scriptc/${helper}/package.json`,'utf8')).version;
if(version!==vendor.version)throw new Error('Matching LLVM helper '+vendor.version+' required');
const link=resolve(checkout,'packages',helper,'bin');
if(!existsSync(link)) { mkdirSync(dirname(link),{recursive:true}); symlinkSync(relative(dirname(link),resolve('node_modules/@scriptc',helper,'bin')),link,'dir'); }
// Workspace package resolution finds the bundled runtime manifests before npm.
// Attach installed binary payloads without copying them into the SDK sources.
for (const name of readdirSync(resolve('node_modules/@scriptc')).filter(name => name.startsWith('runtime-'))) {
  const packaged = resolve('node_modules/@scriptc', name);
  const bundled = join(checkout, 'packages', name);
  if (!existsSync(join(bundled, 'package.json')) || !existsSync(join(packaged, 'runtime-pack.json'))) continue;
  if (JSON.parse(readFileSync(join(packaged, 'package.json'), 'utf8')).version !== vendor.version) throw new Error('Matching runtime pack required: ' + name);
  for (const file of ['runtime-pack.json', 'runtime-pack.verified.json', 'artifacts']) {
    const source = join(packaged, file), target = join(bundled, file);
    if (existsSync(source) && !existsSync(target)) symlinkSync(relative(bundled, source), target, file === 'artifacts' ? 'dir' : 'file');
  }
}
run(process.execPath,['packages/compiler/node_modules/typescript/bin/tsc','-p','packages/compiler/tsconfig.json'],checkout);
console.log(`AnseronUI compiler ready (bundled scriptc v${vendor.version}, upstream ${vendor.revision}, async embedding applied)`);
