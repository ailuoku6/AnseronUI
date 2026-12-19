import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { checkReplay, generate } from './generate-replay.mjs';
import { properties } from '../agent/properties.mjs';
import { translation } from '../agent/translation.mjs';

const source = (code) => ts.createSourceFile('view.tsx', code, ts.ScriptTarget.Latest, true);
const mutate = (from, to) => generate((path) => readFileSync(path, 'utf8').replace(from, to));

test('Replay is reproducible and sensitive to predicates, control flow and unsupported syntax', () => {
  checkReplay();
  const original = generate();
  const changed = mutate('!draft.readyForAck || draft.finalizing', '!draft.readyForAck && draft.finalizing');
  assert.throws(
    () => mutate('!draft || !draft.readyForAck', '!draft.readyForAck || !draft'),
    /Unguarded read/,
  );
  assert.notEqual(changed.source, original.source);
  assert.deepEqual(changed.contexts, original.contexts);
  assert.throws(
    () => mutate('!draft.readyForAck || draft.finalizing', 'Date.now() || draft.finalizing'),
    /Unsupported expression/,
  );
  assert.throws(
    () => mutate('surface.modules.delete(payload.requestId);', 'surface.modules.clear();'),
    /Unexpected action/,
  );
  assert.notDeepEqual(mutate('this.sums[i] += delta', 'this.sums[i] -= delta').contexts, original.contexts);
  assert.notEqual(mutate('sum + this.sums[next] <=', 'sum + this.sums[next] <').source, original.source);
});

test('TSX validator compares child order, key, closures, enclosing control flow and ABI', () => {
  const file = source(
    'function page(){return <View key="one" onClick={()=>go(1)}><Text>A</Text><Text>B</Text></View>}',
  );
  const out =
    'import {jsx as __anseronuiJSX,Fragment as __anseronuiFragment} from "@anseronui/ui/jsx-runtime";function page(){return __anseronuiJSX(View,{onClick:()=>go(1),children:[__anseronuiJSX(Text,{children:"A"}),__anseronuiJSX(Text,{children:"B"})]},"one")}';
  const check = (x) => {
    const { src, out } = translation(file, x);
    return assert.deepEqual(src, out);
  };
  check(out);
  for (const mutant of [
    out.replace('"one"', '"two"'),
    out.replace('go(1)', 'go(2)'),
    out.replace('"A"', '"tmp"').replace('"B"', '"A"').replace('"tmp"', '"B"'),
    out.replace('return', 'throw'),
    out.replace('jsx as', 'other as'),
  ])
    assert.throws(() => check(mutant));
});

test('Pure app contracts generate bounded integer obligations without evaluating code', () => {
  const parse = (body) =>
    properties(
      source('/**\n * @domain 0 10\n * @prove result > x\n */\nfunction next(x:number){return ' + body + '}'),
    )[0];
  const valid = parse('x+1');
  assert.deepEqual(valid.domain, [0, 10]);
  assert.match(valid.statement, /9007199254740991/);
  assert.match(valid.statement, /x0 \+ \(1 : Int\)/);
  for (const value of ['fetch("test")', 'x as number', '0.3', 'x++'])
    assert.match(parse(value).error, /Unsupported/);
  assert.match(properties(source('/** @prove result */\nconst bad=()=>true;'))[0].error, /top-level/);
  assert.match(
    properties(source('/** @prove true); #eval "oops" */\nfunction bad(){return 1}'))[0].error,
    /expression/,
  );
});

test('Heap restoration, dependency indexing, host guards and compiler edits invalidate the audit', () => {
  const baseline = generate();
  for (const [from, to] of [
    [
      'draft.frames.has(owner) || draft.removedFrames.has(owner)',
      'draft.frames.has(owner) && draft.removedFrames.has(owner)',
    ],
    ['current = previous;', 'current = scope;'],
    ['!this.requests.has(requestId) || this.disposed', '!this.requests.has(requestId) && this.disposed'],
    ['!this.disposed && this.runtime.hasPendingWork()', '!this.disposed || this.runtime.hasPendingWork()'],
    ['consumers.add(frame.path);', 'consumers.delete(frame.path);'],
    ['consumers?.delete(frame.path);', 'consumers?.add(frame.path);'],
  ])
    assert.notEqual(mutate(from, to).source, baseline.source, from);
  const compiler = 'ui-compiler/src/index.ts';
  const changed = generate((path) =>
    path.endsWith(compiler)
      ? readFileSync(path, 'utf8').replace('values.push(', 'values.unshift(')
      : readFileSync(path, 'utf8'),
  );
  assert.notEqual(
    changed.contexts['ui-compiler/src/index.lowerTSX'],
    baseline.contexts['ui-compiler/src/index.lowerTSX'],
  );
});

test('Actual compiler variants preserve aliases, nested operand counts, slots and debug labels', async () => {
  const { register } = await import('tsx/esm/api');
  const unregister = register();
  try {
    const { lowerTSX } = await import('../../packages/ui-compiler/src/index.ts');
    const fileName = '/test/page.tsx',
      ui = '/test/packages/ui/src/index.ts';
    const sources = new Map([
      [ui, 'export const View=()=>null, Text=()=>null, definePage=(name,fn)=>fn;'],
      [
        fileName,
        'import {View as Box, Text, definePage} from "./packages/ui/src/index"; function Page({n}:{n:number}){return <Box opacity={n} visible><Text>{n}</Text><Box/></Box>} definePage("home", Page);',
      ],
    ]);
    const options = {
      noLib: true,
      moduleResolution: ts.ModuleResolutionKind.Node10,
      jsx: ts.JsxEmit.Preserve,
    };
    const host = ts.createCompilerHost(options);
    host.fileExists = (name) => sources.has(name);
    host.directoryExists = () => true;
    host.readFile = (name) => sources.get(name);
    host.getSourceFile = (name) =>
      sources.has(name)
        ? ts.createSourceFile(name, sources.get(name), ts.ScriptTarget.Latest, true)
        : undefined;
    const program = ts.createProgram([fileName, ui], options, host);
    const file = program.getSourceFile(fileName);
    for (const optimize of [true, false])
      for (const devtools of [true, false]) {
        const result = lowerTSX(file.text, fileName, { program, optimize, devtools });
        assert.equal(
          result.optimizations.some((p) => p.mode === 'template'),
          optimize,
        );
        const pair = (code) => translation(file, code, optimize, program.getTypeChecker(), devtools);
        const { src, out } = pair(result.source);
        assert.deepEqual(src, out);
        assert.deepEqual(
          src.map((op) => op[2]),
          [0, 0, 2, 1],
        );
        if (optimize) {
          assert.throws(() => pair(result.source.replace('input: 1', 'input: 0')), /slot order/);
          assert.notDeepEqual(pair(result.source.replace('tag: "View"', 'tag: "Text"')).out, src);
        }
        if (devtools) assert.notDeepEqual(pair(result.source.replace('"Page"', '"Wrong"')).out, src);
      }
  } finally {
    unregister();
  }
});

test('Business translation emits guarded arithmetic, data and termination obligations', () => {
  const obligation = (params, body, tags = '') =>
    properties(
      source(
        '/**\n * @domain -10 10\n * @prove result >= 0\n' +
          tags +
          ' */\nfunction app(' +
          params +
          '){' +
          body +
          '}',
      ),
    )[0];
  const rem = obligation('x:number, y:number', 'if (y === 0) return 0; return x % y;');
  assert.match(rem.statement, /Business\.remainder x0 x1/);
  assert.match(rem.statement, /¬ \(x1 = \(0 : Int\)\).*→ \(x1 ≠ 0\)/);
  const division = obligation('x:number', 'return x/3;');
  assert.match(division.statement, /x0 % \(3 : Int\) = 0/);
  assert.match(obligation('x:number', 'return x*x;').statement, /Business\.product/);
  const index = obligation('xs:[number, number], i:number', 'return xs[i];');
  assert.match(index.statement, /0 ≤ x2 ∧ x2 < 2/);
  const recursion = obligation('x:number', 'return app(x);', ' * @unroll 1\n');
  assert.match(recursion.statement, /False/);
  assert.match(
    obligation('x:number', 'while(true){let y=x;}return x;', ' * @unroll 0\n').statement,
    /¬ True/,
  );
  assert.match(obligation('x:number', 'return x;', ' * @unroll 90\n').error, /unroll/);
});

test('Unsupported inputs, side effects, escaped setters and delayed mutable captures fail closed', () => {
  const reject = (code) => assert.match(properties(source(code))[0].error, /Unsupported/);
  for (const code of [
    'function f(a:number[]){return a[0]}',
    'function f(a:{x:number}){a.x=3;return a.x}',
    'function f(a:number){const b=1;b++;return b}',
    'function f(a:number){return Date.now()}',
    'function f(a:number){return a as number}',
    'function f(a:number){return globalThis.eval("1")}',
    'function f(a:number){return (x=>x)(a)}',
    'async function f(p:Promise<number>){let n=0;const job=p.then(()=>n);n++;return job}',
    'async function f(p:Promise<number>){return p.catch(error=>error)}',
  ])
    reject('/** @prove result === 1 */\n' + code);
  const page =
    'import {useState} from "@anseronui/ui";\n/** @invariant n >= 0 */\nfunction Page(){const [n,set]=useState(0);return <View onClick={set}/>;}';
  reject(page);
  reject(page.replace('onClick={set}', 'onClick={()=>{set(1);set(2)}}'));
  reject(page.replace('onClick={set}', 'onClick={()=>set(1)}').replace('@anseronui/ui', 'other'));
});
