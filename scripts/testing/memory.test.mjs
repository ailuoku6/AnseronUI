import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCompileProgram } from '../../packages/ui-compiler/src/program.ts';
import { memoryOwners } from '../agent/memory.mjs';

function owners(code) {
  const file = 'resources.ts';
  const program = createCompileProgram(
    [file],
    { noLib: true },
    {
      [file]: '/** @resource */\ndeclare function watch(): () => void;\n' + code,
    },
  );
  try {
    return memoryOwners(program.getSourceFile(file), program.getTypeChecker(), process.cwd());
  } finally {
    program.dispose();
  }
}

test('Resource extraction uses lexical identity and preserves exceptional exits', () => {
  const [safe, shadow, abrupt, caught] = owners(`
    function safe() { const stop = watch(); const alias = stop; alias(); }
    function shadow() { const stop = watch(); { const stop = watch(); stop(); } }
    function abrupt() { const stop = watch(); try { return; } finally { stop(); } }
    function caught() { const stop = watch(); try { throw 'error'; } catch { stop(); } }
  `);
  assert.equal(safe.witness, undefined);
  assert.deepEqual(
    safe.paths[1].events.map((e) => e.op),
    ['acquire', 'use', 'release'],
  );
  assert.equal(shadow.witness.code, 'RESOURCE_LEAK');
  assert.equal(shadow.witness.id, 1);
  assert.deepEqual(
    shadow.paths.at(-1).events.map((e) => e.id),
    [1, 2, 2],
  );
  assert.equal(abrupt.witness, undefined);
  assert.equal(caught.witness, undefined);
  assert(abrupt.paths.some(p => p.events.some(e => e.op === 'release' && e.id === 1)));
  assert(caught.paths.some(p => p.events.some(e => e.op === 'release' && e.id === 1)));
  const [repeated] = owners(`function f(b:boolean) {
    const enabled = b;
    if (!enabled) return;
    const stop = watch();
    if (enabled) stop();
  }`);
  assert(repeated.paths.length && !repeated.witness);
});

test('Dynamic transfers, shadow APIs and excessive branching never certify', () => {
  const report = owners(`
    function unmodeled() { const stop = watch(); unknown(stop); }
    function custom() { function setTimeout() {} setTimeout(); }
    function dynamic() { const stop = watch(); stop?.(); }
    function overflow(b: boolean) { const stop = watch(); ${'if (b) {} '.repeat(9)}stop(); }
  `);
  assert.equal(report.length, 4);
  assert(report.every((p) => p.reason && !p.paths));
  assert.match(report[3].reason, /limit/);
});

test('A consumer must release the correct binding before ownership can move', () => {
  const [ok, bad, lost] = owners(`
    /** @consumes */
    function take(stop:()=>void){stop();}
    /** @consumes */
    function ignore(stop:()=>void){}
    function ok() {const box={stop:watch()};take(box.stop);}
    function bad() {const stop=watch();ignore(stop);}
    /** @resource */
    function lost() {const stop=watch();try {return stop;}finally{throw 'aborted';}}
  `);
  assert.equal(ok.model, 'transfer');
  const move = ok.paths.flatMap(p => p.events).find(e => e.transfer && e.service);
  assert(move && move.transfer !== move.service);
  assert.equal(move.instruction[0], 'dispose');
  assert.match(bad.reason, /@consumes/);
  assert.equal(lost.witness.code, 'RESOURCE_LEAK');
});

test('Cache aliases and updates outside the checked branch cannot certify', () => {
  const [safe, unsafe, alias] = owners(`
    /** @capacity 2 */
    const ok:number[]=[];
    function push(n:number) { if(ok.length<2) ok.push(n); }
    /** @capacity 2 */
    const wrong:number[]=[];
    function grow(n:number) { if(wrong.length<2) {} else wrong.push(n); }
    /** @capacity 2 */
    const hidden:number[]=[];
    function bypass(n:number){const alias=hidden;alias.push(n);}
  `);
  assert(safe.cap === 2 && safe.writes.every(w => w.bounded));
  assert.equal(unsafe.witness.code, 'CACHE_LIMIT');
  assert.match(alias.reason, /alias/);
});

test('A global closure path includes indirect captures across local bindings', () => {
  const [risk] = owners(`
    const singleton:{read?:()=>string}={};
    function mount(page:{value:string}) {
      const data=page;
      const read=()=>data.value;
      singleton.read=()=>read();
    }
  `);
  assert.equal(risk.witness.code, 'ROOT_CAPTURE');
  assert(Object.values(risk.labels).includes('page'));
});

test('SDK contracts reject missing or commented releases in all language layers', async () => {
  const { nativeOwnership } = await import('../agent/native-ownership.mjs');
  const { readFileSync } = await import('node:fs');
  const load = (p) => readFileSync(p, 'utf8');
  for (const [name, anchor] of [
    ['Core', 'surface.modules.clear();'],
    ['Web', 'this.requests.delete(payload.requestId);'],
    ['C', 'free(ctx);'],
    ['Android', 'extensionRequests.clear()'],
    ['IOS', 'extensionRequests.removeAll()'],
    ['MacOS', 'extensionRequests.removeAll()'],
    ['HarmonyOS', 'this.cancellations.clear();'],
    ['Android bridge', 'anseronui_free(bytes);'],
    ['HarmonyOS bridge', 'anseronui_free(bytes);'],
    ['IOS bridge', 'anseronui_free(bytes)'],
    ['MacOS bridge', 'anseronui_free(bytes)'],
  ]) {
    const { file } = nativeOwnership(load).find((c) => c.name === name);
    assert.throws(
      () =>
        nativeOwnership((p) => (p === file ? load(p).replaceAll(anchor, '/* ' + anchor + ' */') : load(p))),
      /resource contract changed/,
      name,
    );
  }
});
