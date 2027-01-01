import { frameworkProof, dependenciesAllowed } from '../agent/framework-proof.mjs';
import { checkReplay, generate } from './generate-replay.mjs';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync } from 'node:fs';
import { resolve, delimiter } from 'node:path';
import assert from 'node:assert/strict';
import * as provider from 'ts2lean';
const next = provider.certificateFeatures?.includes('safeInteger');
const local = resolve('.verification/lean/bin');
const ts2leanVersion = JSON.parse(readFileSync('package.json', 'utf8')).dependencies.ts2lean;
const engine = 'ts2lean@' + ts2leanVersion;
const env = { ...process.env, PATH: [local, process.env.PATH].join(delimiter) };
function lake(args, input) {
  const r = spawnSync('lake', args, { cwd: 'formal', encoding: 'utf8', input, env });
  if (r.status !== 0) throw Error(r.error?.message ?? r.stdout + r.stderr);
  return r.stdout;
}
const pin = readFileSync('formal/lean-toolchain', 'utf8').trim().split(':v')[1];
assert(lake(['env', 'lean', '--version']).includes('version ' + pin + ','));
checkReplay();
lake(['build']);
if (process.argv[2] !== 'replay') {
  const { names, audit } = frameworkProof(process.cwd());
  const log = lake(
    ['env', 'lean', '-DwarningAsError=true', '--stdin'],
    'import Safety\nimport Layout\nimport Compiler\nimport Jobs\nimport Discovery\nimport Business\nimport Resources\nimport Ownership\n' +
      audit +
      '\n',
  );
  for (const name of names) assert(dependenciesAllowed(log, name), name + ' unexpected dependencies');
  console.log(log);
  const dir = '.verification/tests/formal';
  mkdirSync(dir, { recursive: true });
  const reports = [];
  const manifest = dir + '/template.json';
  writeFileSync(
    manifest,
    JSON.stringify({
      schemaVersion: 2,
      buildId: 'proof-template',
      pages: ['home', 'details'].map((name) => ({
        name,
        export: name + 'Page',
        source: resolve('scripts/templates/app/src/pages/' + name + '.tsx'),
      })),
    }),
  );
  const business = 'scripts/testing/fixtures/business/orders.tsx';
  for (const args of [[], ['--framework', '--config', manifest], ['--file', business]]) {
    const r = spawnSync(process.execPath, ['scripts/anseronui.mjs', 'prove', ...args, '--json'], {
      encoding: 'utf8',
      env,
    });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const report = JSON.parse(r.stdout);
    assert(report.ok && report.proofs.length && report.proofs.every((x) => x.status === 'verified'));
    reports.push(report);
  }
  assert(reports.every((r) => !r.diagnostics.length));
  assert(reports[0].proofs.some((p) => p.templates > 0));
  for (const report of reports) {
    assert.equal(report.coverage.compiler.fullTSXCompiler, false);
    const pages = report.proofs.filter((p) => p.kind === 'tsx');
    if (next && pages.length) {
      assert.equal(report.coverage.compiler.lowering.status,'verified');
      assert.equal(report.coverage.compiler.lowering.selected,pages.length);
      assert(pages.every((p,i) => p.lowering === 'Lowering.artifact'+i));
    }
    for (const page of new Set(pages.map((p) => p.file))) {
      assert.deepEqual(
        pages.filter((p) => p.file === page).map((p) => p.mode),
        ['default', 'plain', 'devtools', 'devtools-plain'],
      );
    }
  }
  // The public CLI must use the extension host, with the same independently
  // checked theorem inventory as Lake. Verify its artifacts, not just counters.
  function extension(report, id, root = '.') {
    const summary = report.extensions.find(x => x.id === 'anseronui.' + id);
    assert.equal(summary.apiVersion, 1);
    assert.equal(summary.provider, 'ts2lean');
    assert.equal(summary.providerVersion, ts2leanVersion);
    const detail = JSON.parse(readFileSync(resolve(root, summary.artifacts, 'report.json'), 'utf8'));
    if (id === 'interval') {
      assert.equal(summary.backend,'defineRules');
      assert.equal(detail.schema,'ts2lean.report/1');
      assert.equal(detail.proofs.length,1);
      assert.equal(detail.proofs[0].symbolic.extension,summary.id);
      assert.equal(detail.ok,summary.status==='verified');
      if(detail.ok) assert(detail.proofs[0].theorems.includes('RuleCert.product_range'));
      return summary;
    }
    {
      assert.equal(summary.backend,'defineRules');
      assert.deepEqual(summary.rules,detail.rules);
      assert.equal(detail.rules.ok, !report.proofs.some(p=>p.kind==='resource' && p.witness));
    }
    assert.equal(detail.schema, 'ts2lean.extension/1');
    assert.equal(detail.extension, summary.id);
    assert.equal(detail.status, summary.status);
    assert.equal(detail.obligations.length, summary.theorems);
    assert.equal(detail.toolchain, report.toolchain);
    return detail;
  }
  const sdkProof = extension(reports[1], 'framework', dir);
  assert.equal(sdkProof.status, 'verified');
  assert.deepEqual(sdkProof.obligations.map(o => o.theorem), names);
  assert.equal(extension(reports[2], 'interval').status, 'verified');
  const pageUnit = extension(reports[2], 'application');
  assert.equal(pageUnit.status, 'verified');
  assert.deepEqual(pageUnit.obligations.map(o => o.origin.file), Array(4).fill(business));
  const { memory, scheduling, discovery } = reports[1].coverage;
  assert.equal(memory.fullECMAScript, false);
  assert.equal(scheduling.fullHostScheduler, false);
  assert.equal(scheduling.fullPromises, false);
  assert.equal(discovery.productionGraphComplete, false);
  // Resolve Lean inside formal/ before running checks outside the elan project.
  const lean = lake(['env', 'which', 'lean']).trim();
  const src = [['element:0', 0], ['element:1', 0], ['context:2', 2]];
  async function lowering(target) {
    const batch = provider.defineRules({mode:'model',apiVersion:1,id:'anseronui.application',
      rules:[{id:'checkArtifact',kind:'lowering',source:src,target}]});
    const report = await provider.verifyModelRules(batch, { out: dir, lean });
    return report.status;
  }
  assert.equal(await lowering(src),'verified');
  for (const out of [[src[1],src[0],src[2]],[...src.slice(0,2),['context:2',1]]])
    assert.equal(await lowering(out),'unknown');
  const obligations = reports[2].proofs.filter((p) => p.kind === 'property');
  assert.deepEqual(
    obligations.map((p) => p.name),
    [
      'invoice',
      'split',
      'sum',
      'double',
      'discounted',
      'order',
      'search',
      'Quantity',
      'half',
      'thirds',
      'walk',
      'capped',
      'retryPrice',
      'Snapshot',
    ],
  );
  assert.equal(reports[2].coverage.business.arbitraryTypeScript, false);
  for (const proof of obligations) {
    assert.equal(proof.engine, engine);
    {
      assert.equal(proof.ts2lean.input,proof.history?'adapted':'source');
      assert.equal(proof.ts2lean.symbolic.extension,proof.name==='invoice'?'anseronui.interval':'anseronui.application');
    }
    assert.equal(proof.ts2lean.version, ts2leanVersion);
    assert.equal(proof.ts2lean.status, 'verified');
    assert(proof.ts2lean.theorems.length > 0);
    if (proof.history) {
      assert(proof.ts2lean.induction);
      assert(proof.ts2lean.theorems.some(n => n.endsWith('_invariant')));
    }
  }
  assert.equal(obligations[0].ts2lean.additionalProof,
    'RuleCert.product_range');
  assert.deepEqual(obligations.find((p) => p.model === 'page').events, [
    'add.onClick',
    'remove.onClick',
    'reset.onClick',
  ]);
  assert.equal(obligations.find((p) => p.name === 'Snapshot').capturesSnapshot, true);
  assert.deepEqual(obligations[0].calls, ['subtotal']);
  assert.equal(reports[1].framework?.theorems, names.length);
  assert(reports[1].proofs.some((p) => p.name === 'increment' && p.ts2lean?.status === 'verified'));
  writeFileSync(dir + '/proofs.json', JSON.stringify({ names, reports }, null, 2));
  console.log(
    names.length + ' audited theorems and ' + reports.flatMap((r) => r.proofs).length + ' app certificates.',
  );
  const resourceProof = (file, expected, strict = true) => {
    const r = spawnSync(process.execPath, [
      'scripts/anseronui.mjs', 'prove', '--memory', ...strict ? ['--strict'] : [], '--file', file, '--json',
    ], { encoding: 'utf8', env });
    assert.equal(r.status, expected, r.stdout + r.stderr);
    return JSON.parse(r.stdout);
  };
  const timers = dir + '/DomTimers.ts';
  writeFileSync(timers, [
    'export function release(){const id=setTimeout(()=>{},10);clearTimeout(id)}',
    'export function leak(){const id=setTimeout(()=>{},10)}',
    'export function twice(){const id=setTimeout(()=>{},10);clearTimeout(id);clearTimeout(id)}',
  ].join('\n'));
  const dom = resourceProof(timers, 1);
  assert.deepEqual(dom.proofs.map(p => [p.status, p.ts2lean.status]), [
    ['verified', 'verified'], ['counterexample', 'counterexample'], ['counterexample', 'verified'],
  ]);
  assert.equal(dom.proofs[2].witness.code, 'DOUBLE_RELEASE');
  assert.equal(dom.proofs[1].ts2lean.violation, 'RESOURCE_LEAK');
  const good = resourceProof('scripts/testing/fixtures/business/resources.ts', 0);
  assert(good.coverage.resources.complete && good.coverage.resources.checked === 6);
  assert(good.proofs.every(p => p.status === 'verified'));
  assert.equal(extension(good, 'ownership').status, 'verified');
  assert(good.proofs.some(p => p.paths.some(x => x.via.some(v => v.reason === 'rejected'))));
  const leaks = resourceProof('scripts/testing/fixtures/business/leaks.ts', 1);
  assert.equal(leaks.coverage.resources.counterexamples, 8);
  // A verified violation theorem is evidence of a leak. The app must fail.
  assert.equal(extension(leaks, 'ownership').status, 'verified');
  assert.equal(leaks.ok, false);
  assert.equal(leaks.coverage.resources.unsupported, 1);
  assert.deepEqual(leaks.proofs.map(p => p.witness?.code), [
    'RESOURCE_LEAK', 'WRONG_HANDLE', 'RESOURCE_ESCAPE', 'DOUBLE_RELEASE', 'USE_AFTER_RELEASE',
    'RESOURCE_LEAK', 'RESOURCE_LEAK', 'RESOURCE_LEAK', undefined,
  ]);
  assert(leaks.diagnostics.some(d => d.message.includes('acquisition threw')));
  assert(leaks.diagnostics.some(d => d.message.includes('rejected')));
  const extended = resourceProof('scripts/testing/fixtures/business/ownership.ts', 0);
  const risks = resourceProof('scripts/testing/fixtures/business/ownership-leaks.ts', 1);
  assert(extended.coverage.resources.complete && extended.coverage.resources.verified === 9);
  assert.equal(risks.coverage.resources.counterexamples, 8);
  assert.deepEqual(risks.proofs.map(p=>p.witness?.code).sort(), [
    'CACHE_LIMIT', 'COLLECTION_RETAINED', 'DOUBLE_RELEASE', 'LATE_REGISTRATION', 'MAP_OVERWRITE',
    'POLL_NOT_CANCELLED', 'REF_OVERWRITE', 'ROOT_CAPTURE',
  ]);
  assert.equal(reports[1].framework.nativeResources.contracts.length, 11);
  // Change the alias target only in the source program. The emitted event trace
  // would be safe on its own, but cannot be a translation of this edited program.
  assert(extended.proofs.some(p=>p.model==='capture'&&p.after.length<p.edges.length));
  assert(extended.proofs.some(p=>p.fenced));
  assert(extended.proofs.some(p=>p.model==='transfer'&&p.paths.some(path=>path.events.some(e=>e.service))));
  const source = readFileSync(extended.artifacts + '/App.lean', 'utf8');
  const changed = source.replace(/\.dispose \d+/, '.dispose 0');
  assert.notEqual(changed, source);
  assert.throws(() => lake(['env','lean','--stdin'], changed), /error:/);
  assert.throws(() => lake(['env','lean','--stdin'], 'import Ownership\nexample : ∀ first tail, Ownership.deliveredCount ⟨true,false,true⟩ true (first :: tail) = 1 := Ownership.retirement _ (by decide)\n'), /error:/);
  const partialFile = dir + '/Partial.ts';
  writeFileSync(partialFile, [
    '/** @resource */',
    'declare function watch(): () => void;',
    'function ok() { const stop = watch(); stop(); }',
    'function loop(b: boolean) { while (b) { const stop = watch(); stop(); } }',
  ].join('\n'));
  const partial = resourceProof(partialFile, 0, false);
  assert.equal(partial.coverage.resources.complete, false);
  assert(partial.diagnostics.some(d => d.code === 'UNSUPPORTED_RESOURCE' && d.severity === 'warning'));
  const strict = resourceProof(partialFile, 1);
  assert(strict.diagnostics.some(d => d.code === 'UNSUPPORTED_RESOURCE' && d.severity === 'error'));
  writeFileSync(dir + '/resources.json', JSON.stringify({good, leaks, extended, risks, partial, strict}, null, 2));
  console.log('Lean checked resource lifetimes, failing paths and partial coverage.');
  // Change one executable path or contract per function. Check that the
  // exact same source files typecheck, then fail their own Lean obligations.
  const brokenFile = dir + '/Orders.tsx';
  writeFileSync(
    dir + '/pricing.ts',
    readFileSync('scripts/testing/fixtures/business/pricing.ts', 'utf8').replace(
      'units * price',
      'units * price + 1',
    ),
  );
  let wrong = readFileSync(business, 'utf8');
  for (const [from, to] of [
    ['n % 3 };', 'n % 0 };'],
    ['values[i]', 'values[i + 1]'],
    ['double(n - 1)', 'double(n)'],
    ['catch {\n    return 0;', 'catch {\n    return -1;'],
    ["'ship' && state.paid", "'ship'"],
    ["'response' && event.id === state.latest", "'response'"],
    ['n < 10 ? n + 1 : n', 'n + 1'],
    ['value / 2', 'value / 4'],
    ['@requires n % 3 === 0', '@requires n >= 0'],
    ['while (i < n)', 'while (i <= n)'],
    ['@initial 0', '@initial 5'],
    ['catch(() => 0)', 'catch(() => 41)'],
    ['count < 10 ? count + 1 : count', 'count + 1'],
  ]) {
    assert(wrong.includes(from), from);
    wrong = wrong.replace(from, to);
  }
  writeFileSync(brokenFile, wrong);
  const mutated = spawnSync(
    process.execPath,
    ['scripts/anseronui.mjs', 'prove', '--file', brokenFile, '--json'],
    { encoding: 'utf8', env },
  );
  assert.equal(mutated.status, 1, mutated.stdout + mutated.stderr);
  const badReport = JSON.parse(mutated.stdout);
  assert(
    badReport.diagnostics.every((d) => d.code === 'LEAN_FAILED'),
    mutated.stdout,
  );
  assert.deepEqual(
    badReport.proofs.filter((p) => p.status === 'failed').map((p) => p.name),
    obligations.map((p) => p.name),
  );
  assert(badReport.proofs.every((p) => p.kind === 'property' || p.status === 'verified'));
  assert.equal(extension(badReport, 'application').status, 'verified');
  assert.equal(extension(badReport, 'interval').status, 'unknown');
  assert(badReport.proofs.filter(p => p.kind === 'property').every(p => p.engine === engine));
  const violations = badReport.proofs.filter(p => p.kind === 'property');
  for (const { name, ts2lean } of violations) {
    if (name === 'double') {
      assert.equal(ts2lean.status, 'unknown');
      assert.equal(ts2lean.violation, 'UNROLL_LIMIT');
    } else {
      assert.equal(ts2lean.status, 'counterexample', name);
      if (name === 'order' || name === 'search') assert.equal(ts2lean.violation, 'INVARIANT_STEP');
    }
  }
  writeFileSync(dir + '/business-negative.json', mutated.stdout);
  console.log(
    'Rejected ' + obligations.length + ' invalid application properties while preserving TSX certificates.',
  );
  // Compile real mutants in memory, independently of the freshness check.
  const mutant = generate((path) =>
    readFileSync(path, 'utf8')
      .replace('revision !== draft.revision) return;', 'revision === draft.revision) return;')
      .replace('consumers.add(frame.path);', 'consumers.delete(frame.path);')
      .replace('current = previous;', 'current = scope;')
      .replace(
        '!this.disposed && this.runtime.hasPendingWork()',
        '!this.disposed || this.runtime.hasPendingWork()',
      ),
  );
  assert.notEqual(mutant.source, readFileSync('formal/Replay.lean', 'utf8'));
  const broken = [
    'import Protocol',
    mutant.source,
    ...['Safety', 'Memory', 'Jobs', 'Discovery'].map((name) =>
      readFileSync('formal/' + name + '.lean', 'utf8').replace(/^import \w+\n/gm, ''),
    ),
  ].join('\n');
  const bad = spawnSync('lake', ['env', 'lean', '--stdin'], {
    cwd: 'formal',
    timeout: 60000,
    input: broken,
    env,
    encoding: 'utf8',
  });
  assert.equal(bad.status, 1, bad.stderr);
  const lines = broken.split('\n');
  const failed = new Set();
  for (const [, line] of bad.stdout.matchAll(/<stdin>:(\d+):\d+: error: /g)) {
    const declaration = lines
      .slice(0, Number(line))
      .findLast((l) => /^(theorem|def|structure|inductive) /.test(l));
    failed.add(declaration?.split(' ')[1]);
  }
  for (const name of ['ackActions', 'scopeRestored', 'flushGate', 'registerAll'])
    assert(failed.has(name), bad.stdout);
  console.log('Production mutations rejected at ' + [...failed].join(', '));
  // Exercise a real generated app, including a file outside the page import graph.
  const demo = mkdtempSync(resolve(dir, 'business-app-'));
  const cli = resolve('scripts/anseronui.mjs');
  const created = spawnSync(process.execPath, [cli, 'create', demo, '--local-framework'], {env,encoding:'utf8'});
  assert.equal(created.status,0,created.stderr);
  const logic = demo + '/src/stock.ts';
  const policy = demo + '/business.contracts.json';
  const baseline = demo + '/baseline.json';
  writeFileSync(baseline, readFileSync(policy));
  function businessCommand(status, ...args) {
    const r = spawnSync(process.execPath,[cli,'prove','--json',...args],{cwd:demo,env,encoding:'utf8'});
    assert.equal(r.status,status,r.stdout+r.stderr);
    return JSON.parse(r.stdout);
  }
  const check = status => businessCommand(status,'--ci','--baseline',baseline);
  const wrongStock = 'export function remaining(stock: number, requested: number): number { return stock - requested; }';
  writeFileSync(logic, wrongStock);
  const uncovered = check(1);
  assert.equal(uncovered.coverage.business.contracts.percent, 50);
  assert(uncovered.diagnostics.some(d => d.code === 'CONTRACT_MISSING'));
  const draft = businessCommand(0,'--draft').contracts.draft;
  const stock = draft.rules.find(r => r.name === 'remaining');
  Object.assign(stock, {requirement:'Subtract the requested units, clamping the result to zero',
    requires:['stock >= 0 && stock <= 100','requested >= 0 && requested <= 100'],
    ensures:['result >= 0','result === (stock < requested ? 0 : stock - requested)']});
  writeFileSync(policy,JSON.stringify(draft));
  assert.deepEqual(businessCommand(0,'--write-contracts').contracts.written,['src/stock.ts']);
  const brokenStock = check(1);
  const witness = brokenStock.diagnostics.find(d => d.code === 'CONTRACT_UNVERIFIED').witness;
  assert(Number(witness.stock) < Number(witness.requested));
  writeFileSync(logic,readFileSync(logic,'utf8').replace('return stock - requested;',
    'return stock < requested ? 0 : stock - requested;'));
  const repaired = check(0);
  assert.equal(repaired.coverage.business.contracts.percent,100);
  assert.equal(repaired.contracts.baselineChecked,true);
  assert.equal(repaired.contracts.ui.length,2);
  writeFileSync(dir+'/business-ci.json',JSON.stringify({uncovered,brokenStock,repaired},null,2));
  console.log('Business CI rejected missing rules and a negative stock witness, then verified the repair.');
  // Require both the ordinary check and a certificate in a mixed application.
  const amount = demo + '/src/amount.ts';
  const twice = 'export function twice(x: bigint) { return x + x }';
  writeFileSync(amount, twice);
  draft.rules.push({id:'billing.twice', requirement:'Double the input', file:'src/amount.ts', name:'twice',
    signature:'export function twice(x: bigint)', ensures:['result === x + x'], certify:true});
  writeFileSync(policy,JSON.stringify(draft));
  businessCommand(0,'--write-contracts');
  const certified = check(0);
  assert.equal(certified.coverage.business.contracts.verified,3);
  assert.equal(certified.coverage.business.certificates.verified,1);
  assert.equal(certified.contracts.targets.find(t => t.name === 'twice').certificate,'verified');
  stock.certify = true;
  writeFileSync(policy,JSON.stringify(draft));
  if (next) {
    const numeric = check(0);
    assert.equal(numeric.coverage.business.certificates.verified,2);
    assert.equal(numeric.contracts.targets.find(t => t.name === 'remaining').certificate,'verified');
    writeFileSync(logic,readFileSync(logic,'utf8').replace('return stock < requested ? 0 : stock - requested;',
      'return stock < requested ? 0 : stock - requested + (0.5 - 0.5);'));
  }
  const denied = check(1);
  assert.equal(denied.contracts.targets.find(t => t.name === 'remaining').status,'uncertified');
  assert.equal(denied.coverage.business.contracts.verified,2);
  if (next) {
    const path = demo+'/src/events.ts';
    const source = [
      'function init(){return 0n}',
      '/** @requires s>=0n @prove r=>r>=0n */',
      'export function step(s:bigint,e:boolean){return e?s+1n:0n}',
      '/** @prove r=>r===x */',
      'export function identity(x:number){return x}',
    ].join('\n');
    const events = status => businessCommand(status,'--certify','--file','src/events.ts','--compose','--induct','step=init');
    writeFileSync(path,source);
    const combined = events(0);
    assert.equal(combined.coverage.business.certificates.composition.claims.length,2);
    assert(combined.proofs[0].ts2lean.induction);
    writeFileSync(path,source.replace('return 0n','return -1n'));
    assert.equal(events(1).coverage.business.certificates.composition,undefined);
    const region = [
      'declare function take():bigint',
      'declare function drop(h:bigint):void',
      '/** @prove r=>r===x */',
      'export function use(x:bigint){const h=take();const alias=h;drop(alias);return x}',
    ].join('\n');
    const ownership = status => businessCommand(status,'--certify','--file','src/events.ts','--resource','take=drop');
    writeFileSync(path,region);
    assert(ownership(0).proofs[0].ts2lean.theorems.some(t=>t.endsWith('_ownership')));
    writeFileSync(path,region.replace('drop(alias);',''));
    assert.equal(ownership(1).proofs[0].ts2lean.certificate.kernelChecked,false);
    writeFileSync(dir+'/composition.json',JSON.stringify(combined,null,2));
  } else {
    assert(businessCommand(1,'--certify','--file','src/amount.ts','--compose').diagnostics.some(d=>d.code==='SOURCE_PROOF_FAILED'));
  }

  const charge = demo + '/src/charge.ts';
  writeFileSync(charge, [
    "import {twice as double} from './amount.js';",
    '/** @prove r => r === (enabled ? x + x : 0n) */',
    'export function charge(x: bigint, enabled: boolean) { return enabled ? double(x) : 0n }',
  ].join('\n'));
  const certify = (status, ...args) => businessCommand(status,'--certify','--file','src/charge.ts',...args);
  const linked = certify(0);
  const entry = linked.proofs[0].ts2lean;
  const [dependency,root] = entry.certificate.functions;
  assert(entry.certificate.kernelChecked && entry.theorems.includes(root.translation));
  assert(dependency.key.endsWith('src/amount.ts#twice') && entry.theorems.includes(dependency.claims[0].theorem));
  const moduleDir = resolve(demo,entry.artifacts);
  const downstream = moduleDir + '/Consumer.lean';
  writeFileSync(downstream, 'import F0\n#check ' + root.claims[0].theorem + '\n');
  // A global lean on PATH must not mask a missing toolchain in the consumer.
  const imported = spawnSync(lean, [downstream], {
    cwd: moduleDir, encoding: 'utf8', env: { ...env, PATH: '', LEAN_PATH: moduleDir },
  });
  assert.equal(imported.status, 0, imported.error?.message ?? imported.stdout + imported.stderr);
  assert(imported.stdout.includes(root.claims[0].theorem), imported.stdout);
  writeFileSync(amount,readFileSync(amount,'utf8').replace('return x + x','return x - x'));
  const mutation = certify(1).proofs[0].ts2lean;
  assert.equal(mutation.certificate.kernelChecked,false);
  assert.notEqual(mutation.certificate.functions[0].sha256,dependency.sha256);
  assert.equal(mutation.leanModule,undefined);
  writeFileSync(amount,'/** @requires x >= 0n @prove r => r === x + x */\n' + twice);
  assert.equal(certify(1).proofs[0].status,'unknown');

  const proofFile = demo + '/trusted.json';
  writeFileSync(charge,'/** @requires b !== 0n @prove r => r === a */\nexport function reconstruct(a: bigint,b: bigint){return (a/b)*b + a%b}');
  writeFileSync(proofFile,JSON.stringify({'src/charge.ts#reconstruct#0':'exact decide_eq_true (Int.tdiv_mul_add_tmod x0 x1)'}));
  assert(certify(0,'--proofs',proofFile).proofs[0].ts2lean.certificate.kernelChecked);
  writeFileSync(proofFile,JSON.stringify({'src/charge.ts#reconstruct#0':'sorry'}));
  assert(certify(1,'--proofs',proofFile).diagnostics.some(d => d.code === 'SOURCE_PROOF_FAILED'));

  const inspectOwner = (status, ...args) => businessCommand(status,'--memory','--strict','--file','src/owner.ts',...args);
  const owner = demo + '/src/owner.ts';
  writeFileSync(owner,'export function run(item:{n:bigint}){ const t=setTimeout(()=>item.n,1); clearTimeout(t); }');
  const safe = inspectOwner(0,'--target-object','item','--max-live','1');
  assert(safe.coverage.resources.complete);
  assert.deepEqual(safe.proofs.map(p => p.model), ['heapReachability','capacity','lexical']);
  const peak = inspectOwner(1,'--max-live','0');
  assert(peak.diagnostics.some(d => d.code === 'CAPACITY_EXCEEDED'));
  assert(peak.proofs.some(p => p.model === 'lexical' && p.status === 'verified'));
  writeFileSync(owner,'export function run(item:{n:bigint}){ return {item} }');
  const retained = inspectOwner(1,'--target-object','item');
  assert(retained.diagnostics.some(d => d.code === 'OBJECT_RETAINED'));
  writeFileSync(owner,'export function run(item:{n:bigint}){ return {...item} }');
  assert.equal(inspectOwner(0,'--target-object','item').coverage.resources.verified,1);
  assert.equal(inspectOwner(1,'--target-object','other').coverage.resources.unsupported,1);
  writeFileSync(dir+'/source-proofs.json',JSON.stringify({certified,denied,linked,mutation,safe,peak,retained},null,2));
  console.log('Verified cross-module certificates, rejected stale contracts, retained objects and peak handle overflow.');
  const fixture = dir + '/Invalid.ts';
  writeFileSync(
    fixture,
    [
      '/** @prove result === x */',
      'export function wrong(x:number){return x===0?1:x;}',
      '/** @prove result > x */',
      'export function overflow(x:number){return x+1;}',
      '/** @prove result >= 0 */',
      'export function clamp(x:number){return x<0?0:x;}',
      '/** @prove result >= 0 */',
      'export function absolute(x:number){return Math.abs(x);}',
      '/** @prove result >= 0 */',
      'export function unsupported(x:number){return Math.random();}',
      '/** @prove r => r === x + 1n */',
      'export function big(x:bigint){return x + 1n;}',
      '/** @prove r => r === x + 1n */',
      'export function badBig(x:bigint){return x + 2n;}',
      '/** @requires x > 0 @requires x < 0 @prove r => r === x */',
      'export function impossible(x:number){return x;}',
      '/** @initial 0 @domain 0 4 @invariant n >= 0 */',
      'export function bounded(n:number, add:number){return add;}',
      '/** @prove result === 0 */',
      'export function callsOutside(){return bounded(0, 5);}',
      '/** @length 33 @prove result === 33 */',
      'export function wide(xs:number[]){return xs.length;}',
      '/** @length 33 @prove result === 32 */',
      'export function badWide(xs:number[]){return xs.length;}',
    ].join('\n'),
  );
  const negative = spawnSync(
    process.execPath,
    ['scripts/anseronui.mjs', 'prove', '--file', fixture, '--json'],
    { encoding: 'utf8', env },
  );
  assert.equal(negative.status, 1, negative.stdout);
  const mixedReport = JSON.parse(negative.stdout);
  assert.equal(mixedReport.ok, false);
  const mixed = mixedReport.proofs;
  assert.deepEqual(mixed.map(p => p.status),
    ['failed', 'failed', 'verified', 'verified', 'unsupported', 'verified', 'failed', 'failed',
     'verified', 'failed', 'verified', 'failed']);
  assert(mixed.every(p => p.engine === engine));
  assert(mixed.slice(-2).every(p => p.ts2lean.symbolic.extension === 'anseronui.application'));
  assert.equal(mixed.at(-1).ts2lean.status, 'counterexample');
  assert.equal(mixed[9].ts2lean.input, 'adapted');
  assert.equal(mixed[9].ts2lean.status, 'counterexample');
  assert.equal(mixed[9].ts2lean.violation, 'CONTRACT_FAILED');
  assert.equal(readFileSync(fixture, 'utf8').includes('@anseronui_'), false);
  assert.equal(mixed[0].ts2lean.witness.x, '0');
  assert.equal(mixed[7].ts2lean.status, 'vacuous');
  const wide = dir + '/Wide.ts';
  writeFileSync(wide, [
    '/** @domain 0 10000 @prove result >= 0 && result <= 10000 */',
    'export async function get(p:Promise<number>){try{return await p}catch{return 0}}',
    '/** @domain 0 10000 @prove result < 1 */',
    'export async function bad(p:Promise<number>){try{return await p}catch{return 0}}',
  ].join('\n'));
  const checkWide = spawnSync(process.execPath, ['scripts/anseronui.mjs', 'prove', '--file', wide, '--json'], {encoding:'utf8',env});
  assert.equal(checkWide.status,1,checkWide.stdout+checkWide.stderr);
  const wideProofs = JSON.parse(checkWide.stdout).proofs;
  assert(wideProofs.every(p => p.ts2lean.input==='source' && p.ts2lean.symbolic.extension==='anseronui.application'));
  assert.deepEqual(wideProofs.map(p => p.ts2lean.status), ['verified','counterexample']);
  const nativeFile = dir + '/Native.ts';
  const nativeSource = [
    '/** @prove r => r === x + 1n */',
    'export function successor(x:bigint){return x + 1n;}',
  ].join('\n');
  writeFileSync(nativeFile, nativeSource);
  const native = spawnSync(process.execPath, ['scripts/anseronui.mjs', 'prove', '--file', nativeFile, '--json'],
    { encoding:'utf8', env });
  assert.equal(native.status, 0, native.stdout + native.stderr);
  const direct = JSON.parse(native.stdout);
  assert.equal(direct.proofs.length, 1);
  assert.equal(direct.proofs[0].ts2lean.status, 'verified');
  assert.equal(readFileSync(nativeFile, 'utf8'), nativeSource);
  // Verify the published structural contracts through our CLI, including
  // statement annotations, quantified collections and interprocedural lemmas.
  const structural = dir + '/Structural.ts';
  const example = new URL('./examples/structural.ts', import.meta.resolve('ts2lean/package.json'));
  writeFileSync(structural, readFileSync(example));
  const integration = spawnSync(process.execPath,
    ['scripts/anseronui.mjs', 'prove', '--file', structural, '--json'], { encoding:'utf8', env });
  assert.equal(integration.status, 0, integration.stdout + integration.stderr);
  const structuralReport = JSON.parse(integration.stdout);
  assert.equal(structuralReport.proofs.length, 15);
  assert(structuralReport.proofs.every(p => p.ts2lean?.status === 'verified'));
  writeFileSync(dir + '/structural.json', integration.stdout);
  console.log(
    'Lean rejected inverted ACK, false postcondition and overflow. Unsupported calls failed closed.',
  );
} else {
  const { ReferenceRuntime } = await import('../../packages/core/src/runtime.ts');
  const { definePage, View, useEffect } = await import('@anseronui/ui');
  const { CommitAssembler, splitCommit } = await import('@anseronui/protocol');
  const trace = [],
    actual = [];
  const record = (event, value) => {
    trace.push(event);
    actual.push(value);
  };
  const commands = Array.from({ length: 8193 }, (_, i) => ({ type: 'RemoveNode', nodeId: i + 1 }));
  const [begin, ...parts] = splitCommit(1, 0, commands),
    end = parts.pop(),
    a = new CommitAssembler();
  a.accept(begin);
  for (const i of [2, 0, 0, 1]) {
    const p = parts[i];
    record('chunk ' + i + ' ' + JSON.parse(p.data)[0].nodeId, a.accept(p));
    if (i === 2) {
      assert.throws(() => a.accept(end), /INCOMPLETE/);
      record('end 3', null);
      assert.throws(() => a.accept({ ...p, data: parts[0].data }), /CONFLICTING/);
      record('chunk 2 1', null);
    }
  }
  const assembled = a.accept(end);
  assert.deepEqual(assembled.commands, commands);
  record(
    'end 3',
    [0, 4096, 8192].map((i) => assembled.commands[i].nodeId),
  );
  let count = 0,
    seq = 0,
    ack = 0;
  const runtime = new ReferenceRuntime({
    bundleBuildId: 'proof',
    pages: [
      definePage('proof', () => {
        useEffect(() => {
          count++;
        }, []);
        return View({});
      }),
    ],
  });
  function send(payload, generation = 1) {
    runtime.post({
      protocolMajor: 2,
      protocolMinor: 0,
      bundleBuildId: 'proof',
      runtimeEpoch: 1,
      surfaceId: 1,
      surfaceGeneration: generation,
      sequence: ++seq,
      ackSequence: ack,
      payload,
    });
    const out = runtime.step();
    for (const e of out) ack = e.sequence;
    return out.map((e) => e.payload);
  }
  const create = { type: 'CreateSurface', page: 'proof', width: 100, height: 100 };
  try {
    const initial = send(create);
    const commit = initial.find((p) => p.type === 'Commit');
    assert.equal(commit.revision, 1);
    record('begin 1 1', count);
    const clock = initial.find((p) => p.purpose === 'renderWatchdog');
    assert.deepEqual(
      send({ type: 'ModuleResult', requestId: clock.requestId, ok: true, value: '' }).find(
        (p) => p.type === 'Commit',
      ),
      commit,
    );
    record('begin 1 1', count);
    send({ type: 'CommitAck', revision: 2 });
    record('ack 1 2', count);
    const reset = send({ type: 'CommitFailed', revision: 1, reason: 'FAILED' }).find(
      (p) => p.type === 'ResetSurface',
    );
    assert.equal(reset.rejectedThroughTransactionId, 1);
    record('reset 1 ' + reset.resetToken + ' 1', count);
    record('core 1 ' + reset.resetToken, count);
    assert(!send({ type: 'ResetAck', resetToken: reset.resetToken + 1 }).some((p) => p.type === 'Commit'));
    record('host 1 ' + (reset.resetToken + 1), count);
    const next = send({ type: 'ResetAck', resetToken: reset.resetToken }).find((p) => p.type === 'Commit');
    record('host 1 ' + reset.resetToken, count);
    assert(next.revision > 1);
    record('begin 1 ' + next.revision, count);
    for (const revision of [1, next.revision, next.revision]) {
      send({ type: 'CommitAck', revision });
      record('ack 1 ' + revision, count);
    }
    assert.equal(count, 1);
    send({ type: 'DestroySurface' });
    record('release 1', count);
    assert.deepEqual(send(create), []);
    record('create 1', count);
    seq = ack = count = 0;
    const newCommit = send(create, 2).find((p) => p.type === 'Commit');
    record('create 2', count);
    record('begin 2 ' + newCommit.revision, count);
    send({ type: 'CommitAck', revision: newCommit.revision }, 1);
    seq--;
    record('ack 1 ' + newCommit.revision, count);
    send({ type: 'CommitAck', revision: newCommit.revision }, 2);
    record('ack 2 ' + newCommit.revision, count);
  } finally {
    runtime.dispose();
  }
  const model = lake(['env', 'lean', '--run', 'Runner.lean'], trace.join('\n') + '\n')
    .trim()
    .split('\n')
    .map((x) => JSON.parse(x));
  mkdirSync('.verification/tests/formal', { recursive: true });
  writeFileSync('.verification/tests/formal/replay.json', JSON.stringify({ trace, actual, model }, null, 2));
  assert.deepEqual(actual, model);
  console.log('Lean and Core agree on ' + trace.length + ' observations.');
  // Independent executable examples. Neither prove nor the static audit reads these observations.
  const js = [Object.is(0, -0), 0 === -0, Object.is(NaN, -NaN), NaN === -NaN];
  const obj = Object.create({ x: 5n });
  obj.x = 6n;
  js.push(obj.x === 6n);
  delete obj.x;
  js.push(obj.x === 5n);
  let scope = 0;
  try {
    const saved = scope;
    scope = 9;
    try {
      throw null;
    } finally {
      scope = saved;
    }
  } catch (e) {
    js.push(e === null && scope === 0);
  }
  js.push(
    await Promise.resolve({
      get then() {
        throw 1;
      },
    }).then(
      () => false,
      (e) => e === 1,
    ),
  );
  const order = [];
  const timer = new Promise((resolve) =>
    setTimeout(() => {
      order.push('task');
      resolve();
    }, 0),
  );
  const settled = await Promise.resolve({
    then(resolve, reject) {
      order.push('job');
      resolve(7n);
      reject(2);
      throw 3;
    },
  });
  js.push(settled === 7n);
  await timer;
  js.push(order.join(',') === 'job,task');
  const word = new Int32Array(new SharedArrayBuffer(4));
  const winners = [1, 2, 3].filter(() => Atomics.compareExchange(word, 0, 0, 1) === 0);
  js.push(winners.join(',') === '1');
  let oldReject;
  const nested = await Promise.resolve({
    then(resolve, reject) {
      oldReject = reject;
      resolve({
        then(accept) {
          oldReject(null);
          accept(8n);
        },
      });
      reject(null);
      throw null;
    },
  });
  js.push(nested === 8n);
  const examples = JSON.parse(lake(['env', 'lean', '--run', 'Examples.lean']));
  assert.deepEqual(js, examples);
  writeFileSync('.verification/tests/formal/examples.json', JSON.stringify({ js, examples }, null, 2));
  console.log('Lean and Node agree on ' + js.length + ' language and queue observations.');
}
