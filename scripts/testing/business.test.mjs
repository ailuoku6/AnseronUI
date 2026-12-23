import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, rmSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { parseSource } from '../agent/syntax.mjs';
import { reviewBusiness, finishBusiness, compareBaseline } from '../agent/business.mjs';

const rule = {id:'price', requirement:'Keep the input', file:'logic.ts', name:'price',
  signature:'export function price(x:number)', requires:['x >= 0'], ensures:['result === x']};
const config = {version:1, minimumCoverage:100, rules:[rule]};
const bare = rule.signature + ' {return x}';
const source = '/** @requires x >= 0 @prove result => result === x */\n' + bare;
const good = {kind:'property',file:'logic.ts',name:'price',line:2,status:'verified'};
function setup(t) {
  const app = realpathSync(mkdtempSync(join(tmpdir(),'app-contract-')));
  t.after(() => rmSync(app,{recursive:true,force:true}));
  const code = join(app, rule.file);
  const policy = join(app, 'business.contracts.json');
  const review = (body = source, data = config, opts = {ci:true}) => {
    writeFileSync(code, body);
    if (data) writeFileSync(policy, JSON.stringify(data));
    const result = {stages:[], ok:true, diagnostics:[], coverage:{business:{}}, proofs:[]};
    reviewBusiness([parseSource(code, body).file], app, opts, result);
    return result;
  };
  return {app, review, code, policy};
}
const has = (r, code) => !r.ok && r.diagnostics.some(d => d.code === code);

test('draft discovers signatures without inventing business intent or editing code', t => {
  const {review, code} = setup(t);
  const r = review(bare,null,{draft:true});
  assert.equal(r.ok,true);
  const [entry] = r.contracts.draft.rules;
  assert.deepEqual([entry.signature, entry.requirement, entry.ensures],[rule.signature, '', []]);
  assert.equal(readFileSync(code,'utf8'),bare);
  assert(has(review(bare,r.contracts.draft), 'CONTRACT_INVALID'));
});

test('write inserts reviewed tags once in source order and preserves the implementation', t => {
  const {review,code} = setup(t);
  const input = bare + '\r\n' + bare.replace('price','next');
  const data = {...config,rules:[rule,{...rule,id:'next',name:'next',signature:rule.signature.replace('price','next')}]};
  const written = review(input,data,{'write-contracts':true});
  assert.deepEqual(written.contracts.written,['logic.ts']);
  const output = readFileSync(code,'utf8');
  assert.equal(output.replace(/\/\*\*[^]*?\*\/\r\n/g,''),input);
  assert.deepEqual(review(output,data,{'write-contracts':true}).contracts.written,[]);
  assert.equal(readFileSync(code,'utf8'),output);
});

test('existing documentation and mismatched claims are never overwritten', t => {
  const {review,code} = setup(t);
  for (const body of ['/** User documentation */\n'+bare, source.replace('===','>=')]) {
    assert(has(review(body,config,{'write-contracts':true}),'CONTRACT_DRIFT'));
    assert.equal(readFileSync(code,'utf8'),body);
  }
});

test('invalid requirements, comments, empty guarantees and duplicate identities fail closed', t => {
  const {review,code} = setup(t);
  for (const data of [{...config,minimumCoverage:0},{...config,minimumCoverage:101},
    {...config,rules:[]},{...config,rules:[rule,rule]},
    ...[{ensures:[]},{requirement:' '},{ensures:['true']},{ensures:['result === result']},
      {ensures:['x */ throw 1 /*']},{requires:['x >= 0 @prove true']},{ensures:['result\n > x']},
      {tags:['@unknown x']},{typo:1}].map(r => ({...config,rules:[{...rule,...r}]}))]) {
    assert(has(review(bare,data,{'write-contracts':true}), 'CONTRACT_INVALID'),JSON.stringify(data));
    assert.equal(readFileSync(code,'utf8'),bare);
  }
});

test('baseline permits more obligations but catches synchronized edits and threshold changes', t => {
  const {app,review} = setup(t);
  const base = join(app,'trusted.json');
  writeFileSync(base,JSON.stringify(config));
  const edit = changes => ({...config,rules:[{...rule,...changes}]});
  assert.deepEqual(compareBaseline(config,edit({ensures:[...rule.ensures,'result >= 0']})),[]);
  for (const change of [{ensures:['result >= 0']},{requires:['x > 0']},{file:'other.ts'},
    {signature:rule.signature+' '},{name:'other'},{requirement:'Other'},{id:'removed'}])
    assert.deepEqual(compareBaseline(config,edit(change)),['price']);
  assert.deepEqual(compareBaseline(config,{...config,minimumCoverage:99}),['minimumCoverage']);
  assert(has(review(source.replace('===','>='),edit({ensures:['result >= x']}),{ci:true,baseline:base}),
    'CONTRACT_BASELINE_CHANGED'));
  assert(has(review(source,config,{ci:true,baseline:base+'-missing'}),'CONTRACT_INVALID'));
});

test('signature drift, narrower inputs, missing targets and uncovered declarations are errors', t => {
  const {review} = setup(t);
  assert.equal(review().ok,true);
  assert(has(review(source.replace('x:number','x:0')),'CONTRACT_SIGNATURE'));
  assert(has(review(source.replace('>= 0','> 0')),'CONTRACT_DRIFT'));
  assert(has(review(bare),'CONTRACT_DRIFT'));
  assert(has(review(source.replace('price','absent')),'CONTRACT_TARGET'));
  for (const extra of ['function missing(){}','const f = () => 1','class A { f(){} }','const a={f(){}}'])
    assert(has(review(source+'\n'+extra),'CONTRACT_MISSING'));
});

test('coverage uses exact ratios, reviewed targets stay mandatory below 100 percent', t => {
  const {review} = setup(t);
  for (const minimumCoverage of [50,51]) {
    const r = review(source+'\nfunction other(){}',{...config,minimumCoverage});
    r.proofs = [good];
    finishBusiness(r);
    assert.equal(r.ok, minimumCoverage === 50);
    assert.equal(r.coverage.business.contracts.percent,50);
  }
  const r = review(source,{...config,minimumCoverage:1});
  r.proofs = [{...good,status:'failed',ts2lean:{witness:{x:'0'}}}];
  finishBusiness(r);
  assert(has(r,'CONTRACT_UNVERIFIED'));
  assert.deepEqual(r.diagnostics[0].witness,{x:'0'});
});

test('only one verified property at the selected source location earns credit', t => {
  const {review} = setup(t);
  for (const proofs of [[good], [], [good,good], [{...good,kind:'tsx'}], [{...good,line:1}],
    ...['failed','unavailable','unsupported','vacuous','emitted','unknown'].map(status=>[{...good,status}])]) {
    const r = review();
    r.proofs = proofs;
    finishBusiness(r);
    assert.equal(r.ok, proofs.length === 1 && proofs[0] === good);
    assert.equal(r.coverage.business.contracts.verified,Number(r.ok));
  }
});

test('CI cannot be narrowed to one file, page or resource pass', () => {
  for (const args of [['--ci','--file','x'],['--ci','--page','home'],['--ci','--memory'],
    ['--baseline','base'],['--draft','--ci'],['--write-contracts','--framework']]) {
    const r = spawnSync(process.execPath,['scripts/anseronui.mjs','prove',...args,'--json'],{encoding:'utf8'});
    assert.equal(r.status,2,r.stdout);
    assert.equal(JSON.parse(r.stdout).diagnostics[0].code,'CLI_ARGUMENT_OR_ENVIRONMENT');
  }
});
