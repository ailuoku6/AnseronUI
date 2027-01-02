import { debugBuildOptions, instrumentSource } from '../packages/devtools/instrumentation/index.mjs';
import { readdir, readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { resolve, relative, dirname, join } from 'node:path';
import { globSync } from 'node:fs';
import { lowerTSX, createCompileProgram } from '../packages/ui-compiler/src/index.ts';
import { originalSource, replaceMapped, sourceMapComment } from '../packages/ui-compiler/src/source-map.ts';
import { coreSourceDirs, coreFingerprint, frameworkFingerprint, businessFingerprint } from './core-inputs.mjs';
import { lowerTimers } from './lower-timers.mjs';
const root = resolve('.');
const configPath = relative(root, resolve(process.argv[2] ?? 'anseronui.config.json'));
const config = JSON.parse(await readFile(resolve(configPath), 'utf8'));
if (!/^[a-z][a-z0-9_-]{0,127}$/.test(config.buildId ?? '') || !Array.isArray(config.pages) || !config.pages.length) throw new Error('Invalid AnseronUI config');
for (const page of config.pages) {
 if (!/^[A-Za-z_$][\w$]*$/.test(page.export) || !page.source.endsWith('.tsx')) throw new Error('Invalid page entry');
}
const mode = process.argv[3] ?? 'business';
if (!['framework', 'business'].includes(mode)) throw new Error('Invalid bundle mode');
const stageTarget = process.argv[4];
if (stageTarget && !['native','macos-arm64','ios-simulator','ios-device','android','harmony','wasm','linux-x64','windows-x64'].includes(stageTarget)) throw new Error('Invalid staging target');
const devtools = debugBuildOptions(stageTarget);
const stage = resolve(stageTarget ? '.verification/source-' + stageTarget + '/' + mode : '.verification/' + mode + '-source');
await rm(stage, {recursive:true, force:true});
await mkdir(stage, {recursive:true});
const aliases = new Map([
 ['anseronui','packages/ui/src/index.ts'],
 ...['core','layout','protocol','ui'].map(name => [`anseronui/${name}`, `packages/${name}/src/index.ts`]),
 ['anseronui/ui/jsx-runtime','packages/ui/src/jsx-runtime.ts'],
 ['anseronui/ui/jsx-dev-runtime','packages/ui/src/jsx-runtime.ts'],
 ['@anseronui/core','packages/core/src/index.ts'], ['@anseronui/layout','packages/layout/src/index.ts'],
 ['@anseronui/protocol','packages/protocol/src/index.ts'], ['@anseronui/ui','packages/ui/src/index.ts'],
 ['@anseronui/ui/jsx-runtime','packages/ui/src/jsx-runtime.ts']
]);
function stagedPath(path) {
 const absolute = resolve(root, path);
 const plugin = (config.npmPlugins ?? []).find(plugin => {
  const base = dirname(resolve(root, plugin.entry));
  return absolute === base || absolute.startsWith(base + '/');
 });
 if (plugin) return join('__npm_plugins__', createHash('sha1').update(plugin.name).digest('hex').slice(0, 12), relative(dirname(resolve(root, plugin.entry)), absolute));
 const projectPath = relative(root, absolute);
 if (!projectPath.startsWith('..')) return projectPath;
 const candidates = (config.sourceDirs ?? []).map(dir => resolve(root, dir))
  .filter(dir => absolute === dir || absolute.startsWith(dir + '/'))
  .sort((a, b) => b.length - a.length);
 const base = candidates[0] ?? absolute;
 const identity = createHash('sha1').update(base).digest('hex').slice(0, 12);
 return join('__external__', identity, relative(base, absolute));
}
for (const plugin of config.npmPlugins ?? []) aliases.set(plugin.name, stagedPath(plugin.entry));
const compileProgram = mode === 'business' ? createCompileProgram(coreSourceDirs(config).flatMap(dir => globSync('**/*.{ts,tsx}', { cwd: resolve(root, dir), exclude: ['**/node_modules/**'] }).map(file => resolve(root, dir, file))), {
 baseUrl: root, paths: { 'anseronui': ['packages/ui/src/index.ts'], 'anseronui/ui': ['packages/ui/src/index.ts'], '@anseronui/ui': ['packages/ui/src/index.ts'] }
}) : undefined;
const optimizationReports = [];
async function copy(path, outputPath = stagedPath(path)) {
 const absolute = resolve(root, path);
 for (const item of await readdir(absolute,{withFileTypes:true})) {
  if (item.isFile() && item.name === 'devtools-log.ts' && !devtools.enabled) continue;
  const name=join(path,item.name);
  const target=join(outputPath,item.name);
  if(item.isDirectory()) await copy(name, target);
  else if(item.name.endsWith('.ts') || item.name.endsWith('.tsx')) {
   let text=await readFile(join(root,name),'utf8');
   let mapped = originalSource(text, target);
   const rewrite = (before, search, replacement, all = false) => {
    if (before !== mapped.source) throw new Error('Source mapping lost before rewrite: ' + name);
    mapped = replaceMapped(mapped, search, replacement, all);
    return mapped.source;
   };
   const output=join(stage,target.replace(/\.tsx$/,'.ts'));
   if(item.name.endsWith('.tsx')) {
    const lowered=lowerTSX(text,name,{devtools:devtools.enabled,program:compileProgram}); if(lowered.diagnostics.length) throw new Error(JSON.stringify(lowered.diagnostics)); text=lowered.source; mapped=lowered.mapped; optimizationReports.push(...lowered.optimizations);
   }
   if (mode === 'business' && !(relative(root, absolute).startsWith('packages/'))) { mapped = lowerTimers(text, output, mapped); text = mapped.source; }
   text = instrumentSource(name.replaceAll('\\', '/'), text, { ...devtools, rewrite });
   if (devtools.enabled && text.includes('__anseronuiDevtoolsLog(') && !name.endsWith('packages/core/src/devtools-log.ts')) {
    const logModule = join(stage, 'packages/core/src/devtools-log.ts');
    let logImport = relative(dirname(output), logModule).replace(/\\/g, '/').replace(/\.ts$/, '.js');
    if (!logImport.startsWith('.')) logImport = './' + logImport;
    text = rewrite(text, /^/, `import { __anseronuiDevtoolsLog } from ${JSON.stringify(logImport)};\n`);
   }
   for(const [alias,target] of aliases) {
    let rel=relative(dirname(output),join(stage,target)).replace(/\.ts$/,'.js'); if(!rel.startsWith('.')) rel='./'+rel;
    text=rewrite(text, '"'+alias+'"','"'+rel+'"', true);
    text=rewrite(text, "'"+alias+"'","'"+rel+"'", true);
   }
   await mkdir(dirname(output),{recursive:true});await writeFile(output,text + sourceMapComment(mapped));
  }
 }
}
const sourceFingerprint = coreFingerprint(root, configPath);
try { for(const dir of coreSourceDirs(mode === 'framework' ? { sourceDirs: [] } : config)) await copy(dir); }
finally { compileProgram?.dispose(); }
const imports = config.pages.map((page, i) => `import { ${page.export} as page${i} } from './${stagedPath(page.source).replace(/\.tsx$/, '.js')}';`).join('\n');
const entry = mode === 'framework' ? `export { version, execute, dispose } from './packages/core/src/kernel.js';\n` : `import { BusinessRuntime } from './packages/core/src/business-runtime.js';
import { BusinessWire } from './packages/core/src/wire.js';
const wire = new BusinessWire();
import { CORE_ABI_VERSION } from './packages/core/src/contracts.js';
import type { CoreResult } from './packages/core/src/contracts.js';
import type { Envelope, InputPayload, OutputPayload } from './packages/protocol/src/index.js';
${imports}
let runtime: BusinessRuntime | null = null;
let outputs: Envelope<OutputPayload>[] = [];
export function version(): number { return CORE_ABI_VERSION; }
export function create(): void { if (runtime !== null) throw new Error('RUNTIME_ALREADY_CREATED'); runtime = new BusinessRuntime({bundleBuildId:${JSON.stringify(config.buildId)}, profile:${!!config.performance?.enabled}, pages:[${config.pages.map((_, i) => 'page' + i).join(',')}]}); }
export function post(input: string): void { if (runtime === null) throw new Error('RUNTIME_NOT_CREATED'); runtime.post(JSON.parse(input) as Envelope<InputPayload>); }
export function advance(): void { outputs.push(...(runtime?.step(1) ?? [])); }
export function step(): string { outputs.push(...(runtime?.takeOutputs() ?? [])); const result = JSON.stringify(outputs); outputs = []; return result; }
export function coreRequest(): string { return wire.next(() => { const request = runtime?.takeCoreRequest(); return request ? JSON.stringify(request) : ''; }); }
export function coreResult(result: string): void { wire.accept(result, value => runtime?.acceptCoreResult(JSON.parse(value) as CoreResult)); }
export function pending(): boolean { return runtime?.hasPendingWork() ?? false; }
export function dispose(): void { runtime?.dispose(); runtime=null; }
`;
await writeFile(join(stage,'entry.ts'),entry);
const profile=JSON.parse(await readFile('packages/core/native/' + mode + '.profile.json','utf8'));profile.entry='entry.ts';delete profile.npm_static;
await writeFile(join(stage,'profile.json'),JSON.stringify(profile,null,2)+'\n');
console.log(stage);
profile.abi.instance_per_thread = false;
profile.abi.localize_runtime = false; // Wasm instances already isolate symbols and memory.
await writeFile(join(stage, 'profile-wasm.json'), JSON.stringify(profile, null, 2) + '\n');
await writeFile(join(stage, 'manifest.json'), JSON.stringify({buildId:config.buildId, protocolMajor:2, runtimeEpoch:1, pages:config.pages.map(page => ({ ...page, name: page.name ?? page.source.split('/').slice(-2, -1)[0] })), configPath, sourceFingerprint, abiVersion: 3, frameworkFingerprint: frameworkFingerprint(root), businessFingerprint: businessFingerprint(root, configPath)}, null, 2) + '\n');

await writeFile(join(stage, "optimization-report.json"), JSON.stringify(optimizationReports, null, 2) + "\n");
