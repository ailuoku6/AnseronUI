import * as ts from 'typescript/unstable/ast';
import { dependenciesAllowed } from './framework-proof.mjs';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync } from 'node:fs';
import { join, relative } from 'node:path';
import { lowerTSX } from '../../packages/ui-compiler/src/index.ts';
import { memoryOwners } from './memory.mjs';
import { extensionRunner, verifyFramework } from './extensions.mjs';
import { adaptContract, leanBinary, engine, verifyContracts } from './ts2lean.mjs';
import { certificateFeatures, sourcePlan, verifySource } from './source-proofs.mjs';
import * as provider from 'ts2lean';
import { finishBusiness } from './business.mjs';
import { properties } from './properties.mjs';
import { translation } from './translation.mjs';

export async function prove(base, program, files, sdk, app, opts, options) {
  const { framework = false, memory = false, strict = false } = opts;
  const formal = join(sdk, 'formal');
  const toolchain = readFileSync(join(formal, 'lean-toolchain'), 'utf8').trim();
  const result = {
    ...base,
    toolchain,
    stages: [...base.stages, 'lean'],
    proofs: [],
    scope:
      'Forest lowering and per-file translation validation. Application properties require @prove or @invariant. Successful certificates cover the stated input assumptions.',
    coverage: {
      business: {
        model:
          'See each ts2lean.model for specific assumptions. Safe integer and exact fraction arithmetic, bigint, structured data, bounded unfolding or induction, settled Promise inputs and inductive state transitions',
        trusted:
          'TypeScript AST translation, stable function bindings, declared parameter shapes and domains, immutable plain data and event delivery to the modeled reducer',
        arbitraryTypeScript: false,
        hostEffects: false,
        unannotatedLogic: false,
        uncontractedDeclarations: [],
      },
      compiler: {
        model: 'All finite descriptor forests, arbitrary operand stacks and continuations',
        trusted: 'TS parser, IR encoder, template decoder, descriptor semantics and runtime ABI',
        fullTSXCompiler: false,
      },
      ...(framework
        ? {
            memory: {
              model: 'Ordinary object, heap, reachability and abrupt completion models',
              fullECMAScript: false,
            },
            scheduling: {
              model:
                'Promise reactions, nested thenables, atomic jobs, independent agents and sequentially consistent 32-bit Atomics',
              fullPromises: false,
              fullSharedMemory: false,
              fullHostScheduler: false,
            },
            discovery: {
              model: 'Context subscriptions, least dependency closure and pure finite-depth rendering',
              trusted: 'Registration and extraction of all concrete dependency edges',
              productionGraphComplete: false,
            },
          }
        : {}),
    },
  };
  if (memory) {
    result.scope = 'Resource ownership at function exit or Effect cleanup. Other proof modes run separately.';
    delete result.coverage.business;
    delete result.coverage.compiler;
    result.coverage.resources = {
      strict,
      model:
        'Lexical handles, refs, collections, polling, ownership transfers, bounded caches and module root captures',
      trusted:
        'Typed AST extraction, stable plain bindings, settled Promise inputs, nonthrowing native get().then registration, atomic acquisition or failure, nonthrowing releases, eventual Effect cleanup declared factory and consumer contracts, standard containers, serialized callbacks and non-reentrant slot replacement',
      arbitraryTypeScript: false,
      heapOrNativeLeaks: false,
      limitations:
        'Only recognized calls. Conservative branches can include infeasible paths. Only lexical traces have a translation certificate. Other models trust structural extraction. No heap sizes or pending Promise lifetimes.',
      unsupported: 0,
      checked: 0,
      verified: 0,
      counterexamples: 0,
      complete: false,
    };
  }
  const error = (file, line, message, code) => {
    result.ok = false;
    result.diagnostics.push({ stage: 'lean', severity: 'error', file, line, column: 1, message, code });
  };
  if (opts.certify) {
    delete result.coverage.compiler;
    result.coverage.business.model = certificateFeatures.length
      ? 'See each checked certificate for its input domain, execution model and assumptions'
      : 'Synchronous bigint and boolean functions with acyclic calls';
    result.coverage.business.trusted = 'TypeScript parsing, binding, typed expression extraction and stable module initialization';
    result.scope = 'Translation certificates for annotated functions in the entry file and their call graphs. No TSX certificate or general JS equivalence.';
  }
  const plan = sourcePlan(files, app, opts, result, error);
  const lowerings = [];
  const batches = [];
  const tables = {},
    locations = [];
  function add(meta, pair) {
    const id = 'proof' + result.proofs.length;
    meta.theorem = id;
    locations.push({ id, meta, pair });
    result.proofs.push(meta);
  }
  for (const f of opts.certify ? [] : files) {
    const file = relative(app, f.fileName);
    if (memory) {
      const timers = [];
      for (const { domTimer, ...info } of memoryOwners(f, program.getTypeChecker(), sdk)) {
        const meta = { kind: 'resource', file, ...info };
        if (info.reason) {
          result.coverage.resources.unsupported++;
          result.proofs.push({ ...meta, status: 'unsupported' });
          result.diagnostics.push({
            stage: 'lean',
            severity: strict ? 'error' : 'warning',
            file,
            line: info.at ?? info.line,
            column: 1,
            message: info.reason,
            code: 'UNSUPPORTED_RESOURCE',
          });
          if (strict) result.ok = false;
        } else {
          meta.status = 'pending';
          add(meta);
          if (domTimer) timers.push({meta, plan: {native:true}});
        }
      }
      if (timers.length) batches.push({file:f, group:timers, safety:true});
      continue;
    }
    const unsupported = (kind, line, message, mode, name) => {
      result.proofs.push({ kind, file, mode, name, line, reason: message, status: 'unsupported' });
      error(file, line, message, 'UNSUPPORTED_PROOF');
    };
    const contracts = properties(f, program.getTypeChecker(), adaptContract);
    for (const decl of f.statements) {
      if (
        ts.isFunctionDeclaration(decl) &&
        decl.body &&
        decl.name &&
        !contracts.some((c) => c.name === decl.name.text)
      )
        result.coverage.business.uncontractedDeclarations.push({
          file,
          name: decl.name.text,
          line: f.getLineAndCharacterOfPosition(decl.getStart()).line + 1,
        });
    }
    const groups = new Map();
    for (const { plan, error: problem, ...info } of contracts) {
      if (problem) unsupported('property', info.line, problem, undefined, info.name);
      else if (plan) {
        const meta = {kind: 'property', file, ...info, engine, status: 'pending'};
        result.proofs.push(meta);
        const key = [plan.unroll, !!plan.product, !!plan.native, !!plan.init].join(':');
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push({ plan, meta });
      } else unsupported('property', info.line, 'Missing rule plan', undefined, info.name);
    }
    for (const group of groups.values()) batches.push({ file: f, contracts, group });
    if (!f.fileName.endsWith('.tsx')) continue;
    for (const [mode, optimize, devtools] of [
      ['default', true, false],
      ['plain', false, false],
      ['devtools', true, true],
      ['devtools-plain', false, true],
    ])
      try {
        const compiled = lowerTSX(f.text, f.fileName, { program, optimize, devtools });
        if (compiled.diagnostics.length) throw Error(compiled.diagnostics[0].message);
        const templates = compiled.optimizations.filter((p) => p.mode === 'template').length;
        const pair = translation(f, compiled.source, templates > 0, program.getTypeChecker(), devtools);
        if (!pair) continue;
        if (
          pair.src.length !== pair.out.length ||
          pair.src.some(
            ([op, id, n], i) => pair.out[i][0] !== op || pair.out[i][1] !== id || pair.out[i][2] !== n,
          )
        )
          error(
            file,
            1,
            'Descriptor or enclosing expression changed during compilation. See contexts.json.',
            'TSX_TRANSLATION_MISMATCH',
          );
        (tables[file] ??= {})[mode] = pair.table;
        const encode = ops => ops.map(([kind, id, arity]) => [kind + ':' + id, arity]);
        if (certificateFeatures.includes('lowering')) {
          lowerings.push({source: encode(pair.src), target: encode(pair.out), origin:{file,line:1,column:1}});
        }
        add(
          { kind: 'tsx', file, mode, line: 1, elements: pair.count, templates, status: 'pending' },
          {source:encode(pair.src), target:encode(pair.out)},
        );
      } catch (e) {
        unsupported('tsx', 1, mode + ' ' + e.message, mode);
      }
  }
  if (!locations.length && !batches.length && !plan) {
    if (result.ok)
      error(
        '',
        1,
        memory ? 'No modeled resource owner found' : 'No JSX or @prove contracts found',
        'EMPTY_PROOF',
      );
    finishBusiness(result);
    return result;
  }
  const root = join(app, '.verification', 'proofs');
  mkdirSync(root, { recursive: true });
  const dir = mkdtempSync(join(root, 'run-'));
  result.artifacts = relative(app, dir);
  writeFileSync(join(dir, 'contexts.json'), JSON.stringify(tables, null, 2));
  const bin = leanBinary(sdk, formal);
  const run = extensionRunner({ result, app, dir, bin });
  if (framework) result.framework = { status: 'unavailable' };
  const version = spawnSync(bin, ['--version'], { cwd: formal, encoding: 'utf8', timeout: 15000 });
  if (version.status !== 0 || !version.stdout.includes('version ' + toolchain.split(':v')[1] + ',')) {
    error(
      '',
      1,
      'Install ' +
        toolchain +
        ' with elan or put the pinned lean on PATH. ' +
        (version.error?.message ?? version.stderr ?? ''),
      'LEAN_UNAVAILABLE',
    );
    for (const p of result.proofs) if (p.status === 'pending') p.status = 'unavailable';
  } else {
    if (framework) {
      try {
        const { names, contracts } = await verifyFramework(sdk, dir, run);
        result.framework = {
          status: 'verified',
          theorems: names.length,
          nativeResources: {
            contracts,
            scope: 'SDK source anchors and abstract successful transfer, cancellation and teardown contracts',
            trusted: 'Serial delivery, unique tokens, nonthrowing cleanup, successful transport and shutdown',
            nativeControlFlowProved: false,
          },
          scope:
            'SDK rules, protocol models, ordinary objects, resource ownership, job queues and dependency closure',
        };
      } catch (e) {
        result.framework.status = 'failed';
        error('Framework.lean', 1, e.message, 'FRAMEWORK_PROOF_FAILED');
      }
    }
    if (locations.length) {
      try {
        const report = await run(memory ? 'anseronui.ownership' : 'anseronui.application', { locations },
          join(dir, 'App.lean'), join(dir, 'lean.log'));
        checkLocal(report);
      } catch (e) {
        for (const { meta } of locations) meta.status = 'failed';
        error('App.lean', 1, e.message, 'LEAN_FAILED');
      }
    }
    await verifyContracts({ batches, options, app, bin, dir, error, result });
    if (lowerings.length) {
      const summary = result.coverage.compiler.lowering = {selected:lowerings.length, status:'failed'};
      const entries = result.proofs.filter(p => p.kind === 'tsx');
      try {
        const checked = await provider.verifyLowering(lowerings, {out:join(dir,'lowering'), lean:bin});
        summary.artifacts = relative(app,checked.artifacts);
        summary.model = checked.model;
        if (checked.status !== 'verified' || checked.extension !== 'ts2lean.lowering' ||
            checked.toolchain !== toolchain || checked.obligations.length !== lowerings.length + 3 ||
            !entries.every((p,i) => checked.obligations[i+3]?.theorem === 'Lowering.artifact'+i &&
              checked.obligations[i+3].origin?.file === p.file))
          throw Error(checked.diagnostic?.message ?? 'Incomplete lowering manifest');
        summary.status = 'verified';
        entries.forEach((p,i) => { p.lowering = checked.obligations[i+3].theorem; });
      } catch (e) {
        for (const p of entries) if (p.status === 'verified') p.status = 'failed';
        error('Lowering.lean',1,e.message,'LOWERING_FAILED');
      }
    }
    if (plan) await verifySource(plan, {app, bin, dir, options, files, error});
  }
  function checkLocal(report) {
    if (report.obligations.length !== locations.length ||
        !locations.every(({id}, i) => report.obligations[i].theorem === id))
      throw Error('Incomplete application proof manifest');
    const log = report.log ? readFileSync(report.log, 'utf8') : '';
    const messages = [...log.matchAll(/Extension\.lean:(\d+):\d+: error: ([^\n]*)/g)];
    const lines = readFileSync(report.leanFile, 'utf8').split('\n');
    const starts = new Map();
    for (const [i, line] of lines.entries()) {
      const match = /^theorem (proof\d+) /.exec(line);
      if (match) starts.set(match[1], i + 1);
    }
    for (const [i, { meta, id }] of locations.entries()) {
      const problem = messages.find((m) => +m[1] >= starts.get(id) &&
        +m[1] < (starts.get(locations[i + 1]?.id) ?? Infinity));
      const valid = dependenciesAllowed(log, id);
      meta.status = problem || !valid ? 'failed' : 'verified';
      if (meta.kind === 'resource' && meta.status === 'verified' && meta.witness) {
        meta.status = 'counterexample';
        const { code, id, index, line: at } = meta.witness;
        const resource = meta.resources?.find((r) => r.id === id);
        const where = resource
          ? resource.api + ' #' + id + ' acquired at line ' + resource.line
          : (meta.witness.detail ?? 'unowned handle');
        const via = (meta.paths?.[index]?.via ?? []).map((v) => v.reason + ' at line ' + v.line);
        error(
          meta.file,
          at,
          [code, where, ...(meta.paths ? ['path ' + (index + 1)] : []), ...via].join(', '),
          code,
        );
      }
      if (meta.status === 'failed')
        error(meta.file, meta.line, problem?.[2] || 'Missing or invalid proof. See lean.log', 'LEAN_FAILED');
    }
    if (report.status !== 'verified') {
      if (!messages.length || result.ok)
        error('', 1, report.diagnostic?.message ?? 'Lean exited unexpectedly',
          report.status === 'unavailable' ? 'LEAN_UNAVAILABLE' : 'LEAN_FAILED');
      for (const { meta } of locations)
        if (meta.status === 'verified' && !messages.length) meta.status = 'unavailable';
    }
  }
  if (plan?.command === 'certify') {
    result.coverage.business.certificates = {
      providerFeatures: certificateFeatures,
      composition: plan.composition,
      selected: plan.tasks.length, verified: plan.tasks.filter(t => t.meta.status === 'verified').length,
      trusted: 'TypeScript parsing, binding and extraction to the typed core',
      fullTypeScript: false,
    };
  }
  if (memory) {
    const coverage = result.coverage.resources;
    coverage.unsupported += plan?.tasks.filter(t => t.meta.status === 'unsupported').length ?? 0;
    coverage.counterexamples = result.proofs.filter((p) => p.status === 'counterexample').length;
    coverage.verified = result.proofs.filter((p) => p.status === 'verified').length;
    coverage.checked = coverage.verified + coverage.counterexamples;
    coverage.byModel = {};
    for (const proof of result.proofs) {
      const totals = (coverage.byModel[proof.model ?? 'unsupported'] ??= {});
      totals[proof.status] = (totals[proof.status] ?? 0) + 1;
    }
    coverage.complete = result.ok && coverage.unsupported === 0 && coverage.checked === result.proofs.length;
  }
  finishBusiness(result);
  writeFileSync(join(dir, 'report.json'), JSON.stringify(result, null, 2));
  return result;
}
