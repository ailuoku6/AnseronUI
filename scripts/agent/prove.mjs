import * as ts from 'typescript/unstable/ast';
import { frameworkProof, dependenciesAllowed } from './framework-proof.mjs';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync } from 'node:fs';
import { delimiter, join, relative } from 'node:path';
import { lowerTSX } from '../../packages/ui-compiler/src/index.ts';
import { memoryOwners } from './memory.mjs';
import { properties } from './properties.mjs';
import { translation } from './translation.mjs';

export function certificate({ src, out }) {
  // Reconstruct a source forest from the source descriptor arities only.
  // Output is a flat stack program decoded independently by translation().
  const stack = [];
  const forest = (nodes) => nodes.reduceRight((rest, node) => '(.cons ' + node + ' ' + rest + ')', '.nil');
  for (const [op, id, n] of src) {
    if (n > stack.length) throw Error('Malformed source forest');
    const args = stack.splice(stack.length - n, n);
    stack.push('(.' + (op === 'element' ? 'jsx' : 'context') + ' ' + id + ') ' + forest(args));
  }
  if (stack.length !== 1) throw Error('Missing source root');
  const code = out.map(([op, id, n]) => '.' + (op === 'element' ? 'call' : 'context') + ' ' + id + ' ' + n);
  return (
    '(s : Semantics σ) :\n    run s [' +
    code.join(',') +
    '] [] =\n    some (interpret s ' +
    forest(stack) +
    ').reverse := by\n  apply certified\n  rfl'
  );
}
export function prove(base, program, files, sdk, app, framework = false, memory = false, strict = false) {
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
          'Safe integers and exact binary fractions, immutable data, pure static calls, bounded unfolding with a proved exit, settled Promise inputs and inductive state transitions',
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
  const body = [
    ...(memory
      ? [
          readFileSync(join(formal, 'Resources.lean'), 'utf8'),
          readFileSync(join(formal, 'Ownership.lean'), 'utf8').replace(/^import Resources\n/, ''),
        ]
      : [
          readFileSync(join(formal, 'Compiler.lean'), 'utf8'),
          readFileSync(join(formal, 'Business.lean'), 'utf8').replace(/^import Std\n/, ''),
          'open Translation',
        ]),
    'set_option maxRecDepth 4096',
    'set_option maxHeartbeats 4000000',
  ];
  const tables = {},
    locations = [];
  function add(meta, statement) {
    const id = 'proof' + result.proofs.length;
    meta.theorem = id;
    const line = body.join('\n').split('\n').length + 1;
    locations.push({ id, line, meta });
    result.proofs.push(meta);
    body.push(
      'theorem ' + id + (meta.kind === 'tsx' ? ' {σ : Type} ' : ' ') + statement,
      '#print axioms ' + id,
    );
  }
  for (const f of files) {
    const file = relative(app, f.fileName);
    if (memory) {
      for (const { statement, ...info } of memoryOwners(f, program.getTypeChecker(), sdk)) {
        const meta = { kind: 'resource', file, ...info };
        if (!statement) {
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
        } else add({ ...meta, status: 'pending' }, statement);
      }
      continue;
    }
    const unsupported = (kind, line, message, mode, name) => {
      result.proofs.push({ kind, file, mode, name, line, reason: message, status: 'unsupported' });
      error(file, line, message, 'UNSUPPORTED_PROOF');
    };
    const contracts = properties(f, program.getTypeChecker());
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
    for (const { statement, error: problem, ...info } of contracts) {
      if (problem) unsupported('property', info.line, problem, undefined, info.name);
      else add({ kind: 'property', file, ...info, status: 'pending' }, statement);
    }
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
        add(
          { kind: 'tsx', file, mode, line: 1, elements: pair.count, templates, status: 'pending' },
          certificate(pair),
        );
      } catch (e) {
        unsupported('tsx', 1, mode + ' ' + e.message, mode);
      }
  }
  if (!locations.length) {
    if (result.ok)
      error(
        '',
        1,
        memory ? 'No modeled resource owner found' : 'No JSX or @prove contracts found',
        'EMPTY_PROOF',
      );
    return result;
  }
  const root = join(app, '.verification', 'proofs');
  mkdirSync(root, { recursive: true });
  const dir = mkdtempSync(join(root, 'run-'));
  result.artifacts = relative(app, dir);
  writeFileSync(join(dir, 'App.lean'), body.join('\n') + '\n');
  writeFileSync(join(dir, 'contexts.json'), JSON.stringify(tables, null, 2));
  function lean(args) {
    return spawnSync('lean', args, {
      cwd: formal,
      encoding: 'utf8',
      timeout: 120000,
      maxBuffer: 16 * 1024 * 1024,
      env: { ...process.env, PATH: [join(sdk, '.verification/lean/bin'), process.env.PATH].join(delimiter) },
    });
  }
  if (framework) result.framework = { status: 'unavailable' };
  const version = lean(['--version']);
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
    for (const { meta } of locations) meta.status = 'unavailable';
  } else {
    if (framework) {
      try {
        const { source, names, contracts } = frameworkProof(sdk);
        writeFileSync(join(dir, 'Framework.lean'), source);
        const check = lean(['-DwarningAsError=true', join(dir, 'Framework.lean')]);
        const output = [check.stdout, check.stderr, check.error?.message].filter(Boolean).join('\n');
        writeFileSync(join(dir, 'framework.log'), output);
        if (check.status !== 0 || !names.every((name) => dependenciesAllowed(output, name)))
          throw Error('Framework proof failed. See framework.log');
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
    const r = lean(['-DwarningAsError=true', join(dir, 'App.lean')]);
    const log = [r.stdout, r.stderr, r.error?.message].filter(Boolean).join('\n');
    writeFileSync(join(dir, 'lean.log'), log);
    const messages = [...log.matchAll(/App\.lean:(\d+):\d+: error: ([^\n]*)/g)];
    for (const [i, { line, meta, id }] of locations.entries()) {
      const problem = messages.find((m) => +m[1] >= line && +m[1] < (locations[i + 1]?.line ?? Infinity));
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
    if (r.status !== 0) {
      if (!messages.length || result.ok)
        error('', 1, log.slice(0, 500) || 'Lean exited unexpectedly', 'LEAN_FAILED');
      for (const { meta } of locations)
        if (meta.status === 'verified' && !messages.length) meta.status = 'unavailable';
    }
  }
  if (memory) {
    const coverage = result.coverage.resources;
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
  writeFileSync(join(dir, 'report.json'), JSON.stringify(result, null, 2));
  return result;
}
