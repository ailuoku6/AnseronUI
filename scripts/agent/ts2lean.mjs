import * as ts from 'typescript/unstable/ast';
import { verify, version } from 'ts2lean';
import { spawnSync } from 'node:child_process';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { max, requireProof as need } from './terms.mjs';

export const engine = 'ts2lean@' + version;
const edit = (node, text) => [node.getStart(), node.end, text];
const proofTags = new Set(['domain', 'length', 'unroll', 'initial', 'invariant', 'requires', 'prove']);

// Translate the application's shorthand, preserving the domain of every leaf.
// An unsupported shape stays with Business.lean BEFORE any proof is attempted.
export function adaptContract({ fn, opts, shapes, names, page, resolve, expression }) {
  const [lo, hi] = opts.domain;
  const bounded = lo !== -max || hi !== max;
  const lengths = [],
    bounds = [],
    events = [],
    edits = [],
    extra = [];
  const invariant = opts.invariants.length > 0;
  const name = fn.name.text;
  const prefix = '__anseronui_' + fn.getStart() + '_';
  const init = prefix + 'init';
  const state = page?.name ?? names[0];
  let leaves = 0;
  function collect(v, key, guards, depth = 0) {
    if (depth > 3) return false;
    if (v.kind === 'record')
      return [...v.fields].every(([k, x]) => collect(x, key + '.' + k, guards, depth + 1));
    if (v.kind === 'array') {
      if (invariant || v.items.length > 32 || (depth && v.list)) return false;
      if (v.list) lengths.push(key + '.length === ' + v.items.length);
      return v.items.every((x, i) => collect(x, key + '[' + i + ']', guards, depth + 1));
    }
    if (v.kind === 'promise') {
      if (invariant || !['boolean', 'string', 'number'].includes(v.value.kind)) return false;
      leaves += 2;
      if (bounded && v.value.kind === 'number') {
        // @requires cannot address a future fulfillment. A literal union
        // restricts only the payload, retaining the independent rejection path.
        if (hi - lo > 127) return false;
        const payload = fn.parameters[names.indexOf(key)].type.typeArguments[0];
        edits.push(edit(payload, Array.from({ length: hi - lo + 1 }, (_, i) => lo + i).join(' | ')));
      }
      return true;
    }
    leaves++;
    if (bounded && v.kind === 'number') guards.push(key + ' >= ' + lo + ' && ' + key + ' <= ' + hi);
    return true;
  }
  if (page && !['number', 'boolean'].includes(shapes[0].kind)) return;
  for (const [i, shape] of shapes.entries())
    if (!collect(shape, page ? state : names[i], invariant && i ? events : bounds)) return;
  if (page) {
    events.push('event >= 0 && event < ' + page.handlers.length);
    leaves++;
    if (page.captured) collect(shapes[0], prefix + 'snapshot', events);
  }
  if (leaves > 32 || (invariant && !/^[a-zA-Z_$][\w$]*$/.test(name))) return;
  const calls = new Set(),
    seen = new Set();
  let product = false;
  function inspect(n) {
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression)) {
      const callee = resolve(n.expression, ts.isFunctionDeclaration);
      if (callee?.body && !seen.has(callee)) {
        seen.add(callee);
        calls.add(callee.name.text);
        inspect(callee.body);
      }
    }
    if (
      ts.isBinaryExpression(n) &&
      n.operatorToken.kind === ts.SyntaxKind.AsteriskToken &&
      !ts.isNumericLiteral(n.left) &&
      !ts.isNumericLiteral(n.right)
    )
      product = true;
    n.forEachChild(inspect);
  }
  inspect(fn.body);
  // Preserve the old integer interval lemma for nonlinear goals. The generic
  // emitter still owns the TS semantics and the full set of proof obligations.
  if (product && invariant) return;
  if (invariant) need(!fn.getSourceFile().text.includes(prefix), 'reserved induction identifier');
  if (invariant) {
    function checkNested(node) {
      need(
        !ts
          .getJSDocTags(node)
          .some(
            (t) =>
              proofTags.has(t.tagName.text) ||
              ['assert', 'decreases', 'lemma', 'pure', 'modifies'].includes(t.tagName.text),
          ),
        'nested transition annotations',
      );
      node.forEachChild(checkNested);
    }
    checkNested(fn.body);
  }
  const valid = events.map((g) => '(' + g + ')').join(' && ');
  const guard = valid ? 'if (!(' + valid + ')) return ' + state + '; ' : '';
  const requirements = [...lengths, ...bounds, ...opts.requires, ...opts.invariants];
  const tags = requirements.map((s) => '@requires ' + s);
  for (const claim of opts.claims) {
    const arrow = ts.isArrowFunction(expression(claim));
    need(!arrow || !valid, 'use @prove expr for guarded transitions');
    const body = valid ? '!(' + valid + ') || (' + claim + ')' : claim;
    tags.push('@prove ' + (arrow ? claim : 'result => ' + body));
  }
  // ts2lean checks invariant preservation in addition to step claims.
  // Repeat the invariant on the result when no separate claim is present.
  if (!opts.claims.length) {
    const predicate = expression(opts.invariants[0]);
    const refs = [];
    function visit(n) {
      if (
        ts.isIdentifier(n) &&
        n.text === state &&
        !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n)
      )
        refs.push(n);
      n.forEachChild(visit);
    }
    visit(predicate);
    let claim = predicate.getText();
    for (const ref of refs.reverse()) {
      const offset = ref.getStart() - predicate.getStart();
      claim = claim.slice(0, offset) + 'result' + claim.slice(offset + ref.end - ref.getStart());
    }
    tags.push('@prove result => ' + claim);
  }
  const contract = tags.join(' ');
  need(!contract.includes('*/') && !contract.includes('\n'), 'expected single-line contract expressions');
  if (invariant) {
    const initial = page ? page.initial.getText() : expression(opts.initial).getText();
    const type = page ? shapes[0].kind : fn.parameters[0].type.getText();
    extra.push('function ' + init + '(): ' + type + ' { return (' + initial + '); }');
    if (page) {
      // A functional updater sees current state. A closure can independently
      // observe any old render value within the declared snapshot domain.
      const snapshot = prefix + 'snapshot';
      const args = [state + ': ' + type, 'event: number'];
      if (page.captured) args.push(snapshot + ': ' + type);
      const branches = page.handlers.map(({ value, param }, i) => {
        const params = [],
          inputs = [];
        if (param) {
          params.push(param + ': ' + type);
          inputs.push(state);
        }
        if (page.captured && param !== state) {
          params.push(state + ': ' + type);
          inputs.push(snapshot);
        }
        const body = ts.isBlock(value) ? value.getText() : '{ return (' + value.getText() + '); }';
        const handler = prefix + 'update' + i;
        extra.push('function ' + handler + '(' + params.join(', ') + ') ' + body);
        return 'if (event === ' + i + ') return ' + handler + '(' + inputs.join(', ') + ');';
      });
      extra.push(
        '/** ' + contract + ' */',
        'function ' + prefix + 'step(' + args.join(', ') + ') {',
        guard,
        ...branches,
        'return ' + state + '; }',
      );
    } else if (guard) {
      // Guard only the induction step. Calls from other functions and recursive
      // re-entry must still resolve to the unguarded original implementation.
      const params = fn.parameters.map((p) => p.getText()).join(', ');
      extra.push(
        '/** ' + contract + ' */',
        'function ' + prefix + 'step(' + params + ') {',
        guard,
        fn.body.getText().slice(1),
      );
    }
  }
  return {
    fn,
    calls: [...calls],
    unroll: opts.unroll,
    edits,
    extra,
    product,
    contract: guard ? undefined : contract,
    target: guard ? prefix + 'step' : name,
    init: invariant ? init : undefined,
  };
}

// ts2lean selects entire files and has one unfolding budget per invocation.
// Make isolated, auditable input copies only when the source needs adapting.
function projectSource(file, group, contracts) {
  const edits = [],
    extra = [];
  for (const st of file.statements) {
    if (
      (ts.isImportDeclaration(st) || ts.isExportDeclaration(st)) &&
      st.moduleSpecifier?.text.startsWith('.')
    )
      edits.push(
        edit(st.moduleSpecifier, JSON.stringify(resolve(dirname(file.fileName), st.moduleSpecifier.text))),
      );
  }
  for (const item of contracts) {
    const active = group.find((x) => x.plan === item.plan);
    const fn = item.plan?.fn ?? file.statements.find((s) => s.name?.text === item.name);
    if (!fn) continue;
    const tags = ts.getJSDocTags(fn);
    if (active?.plan.native) {
      for (const t of tags) if (t.tagName.text === 'unroll') edits.push(edit(t.tagName, 'anseronuiUnroll'));
      continue;
    }
    let header = active?.plan.contract;
    function hide(n) {
      for (const t of ts.getJSDocTags(n)) {
        if (t.parent.parent !== n) continue;
        if (active && (n !== fn || !proofTags.has(t.tagName.text))) continue;
        if (
          proofTags.has(t.tagName.text) ||
          ['assert', 'decreases', 'pure', 'modifies', 'lemma'].includes(t.tagName.text)
        ) {
          edits.push(edit(t.tagName, (header ? header.slice(1) + ' @' : '') + 'anseronui_' + t.tagName.text));
          header = undefined;
        }
      }
      n.forEachChild(hide);
    }
    hide(fn);
    if (active) {
      edits.push(...active.plan.edits);
      extra.push(...active.plan.extra);
    }
  }
  let source = file.text;
  for (const [start, end, replacement] of edits.sort((a, b) => b[0] - a[0]))
    source = source.slice(0, start) + replacement + source.slice(end);
  return source + '\n' + extra.join('\n') + '\n';
}

// Only add tactics, never assumptions. Recheck the complete emitted file,
// including feasibility and every intermediate overflow/index obligation.
async function intervalProof(proof, domain, formal, run) {
  const names = proof.theorems ?? [];
  if (
    proof.status !== 'emitted' ||
    !/^ts2lean\.F\d+_feasible$/.test(names[0]) ||
    names.length < 2 ||
    !names.slice(1).every((n, i) => n === names[0].replace(/feasible$/, 'goal' + i))
  )
    return false;
  const [a, b] = domain;
  const original = readFileSync(proof.leanFile, 'utf8');
  const lines = original.split('\n');
  for (const [i, statement] of lines.entries()) {
    if (!statement.startsWith('theorem ts2lean.') || !statement.includes('_goal')) continue;
    const products = new Set([...statement.matchAll(/(_v\d+) \* (_v\d+)/g)].map((m) => m[1] + ' ' + m[2]));
    if (!products.size || !lines[i + 1].startsWith('  first | ')) continue;
    const interval = '(' + a + ') (' + b + ')';
    const hints = [...products].map(
      (vars) => `    try have := Business.product ${vars} ${interval} ${interval} (by omega) (by omega)`,
    );
    lines[i + 1] = ['  first', '  | intros', ...hints, '    omega', '  | ' + lines[i + 1].trim()].join('\n');
  }
  const file = proof.leanFile.replace(/\.lean$/, '-interval.lean');
  const lemma = readFileSync(join(formal, 'Business.lean'), 'utf8');
  const extension = {
    apiVersion: 1,
    id: 'anseronui.interval',
    generate() {
      return {
        source: (lemma + '\n' + lines.join('\n')).replace(/^import Std\n|^#print axioms .*$/gm, ''),
        obligations: names.map(theorem => ({ theorem })),
        model: ['ts2lean integer obligations with kernel-checked product interval bounds'],
      };
    },
  };
  const report = await run(extension, null, file, file + '.log');
  return report.status === 'verified' && report.obligations.length === names.length &&
    report.obligations.every((o, i) => o.theorem === names[i]);
}

export function leanBinary(sdk, formal) {
  const local = join(sdk, '.verification/lean/bin/lean');
  // elan selects toolchains by cwd. ts2lean launches Lean from the app.
  return existsSync(local)
    ? local
    : spawnSync('elan', ['which', 'lean'], { cwd: formal, encoding: 'utf8' }).stdout?.trim() || 'lean';
}

export async function verifyContracts({ batches, options, app, bin, formal, dir, run, error }) {
  const { extends: parent, baseUrl, ...settings } = options;
  for (const [i, { file, group, contracts, safety }] of batches.entries()) {
    const out = join(dir, 'ts2lean', String(i));
    mkdirSync(out, { recursive: true });
    const { unroll, product } = group[0].plan;
    const project = join(out, 'tsconfig.json');
    const direct =
      safety ||
      (unroll === undefined && group.length === contracts.length && group.every((x) => x.plan.native));
    const input = direct ? file.fileName : join(out, basename(file.fileName));
    try {
      if (!direct) writeFileSync(input, projectSource(file, group, contracts));
      writeFileSync(
        project,
        JSON.stringify(
          {
            extends: parent,
            files: [input],
            include: [],
            compilerOptions: { target: 'es2022', skipLibCheck: true, types: [], ...settings },
          },
          null,
          2,
        ),
      );
      const induct = Object.fromEntries(
        group.filter((x) => x.plan.init).map((x) => [x.plan.target, x.plan.init]),
      );
      const report = await verify({
        command: safety ? 'safety' : product ? 'emit' : 'check',
        lean: bin,
        project,
        files: [input],
        out,
        unroll,
        ...(safety ? { checks: ['resourceLifecycle'] } : { induct }),
      });
      const pending = new Set(report.proofs);
      for (const { plan, meta } of group) {
        const id = '#' + (plan.target ?? meta.name) + (safety ? ':resourceLifecycle' : ':business');
        const p = [...pending].find((x) => x.source.file === input && x.id.endsWith(id));
        if (!p) throw Error('Missing ts2lean target ' + id);
        pending.delete(p);
        const diagnostic =
          report.diagnostics.find((d) => d.proofId === p.id) ?? report.diagnostics.find((d) => !d.proofId);
        meta.ts2lean = {
          version,
          status: p.status,
          id: p.id,
          artifacts: relative(app, report.artifacts),
          model: p.model,
          theorems: p.theorems,
          induction: p.induction,
          dependencies: p.dependencies,
          leanFile: p.leanFile && relative(app, p.leanFile),
          witness: p.witness,
          violation: p.violation?.code,
          diagnostic: diagnostic?.code,
        };
        if (safety) {
          // The local certificate also checks aliases, double release and escape.
          // A weaker timer result must never clear a local failure.
          meta.engine = p.status === 'unsupported' ? 'Ownership.lean' : engine + ' + Ownership.lean';
          if (p.status === 'unsupported' || meta.status !== 'verified') continue;
          if (p.status !== 'verified') {
            meta.status =
              p.status === 'counterexample'
                ? 'counterexample'
                : p.status === 'unavailable'
                  ? 'unavailable'
                  : 'failed';
            error(
              meta.file,
              meta.line,
              diagnostic?.message ?? 'Timer verification failed',
              p.violation?.code ?? (p.status === 'unavailable' ? 'LEAN_UNAVAILABLE' : 'LEAN_FAILED'),
            );
          }
          continue;
        }
        const augmented = product && await intervalProof(p, meta.domain, formal, run);
        const verified =
          augmented ||
          (p.status === 'verified' &&
            p.theorems?.length &&
            (!plan.init || (p.induction && p.theorems.some((n) => n.endsWith('_invariant')))));
        meta.status = verified
          ? 'verified'
          : ['unsupported', 'invalid'].includes(p.status)
            ? 'unsupported'
            : p.status === 'unavailable'
              ? 'unavailable'
              : 'failed';
        if (product) {
          meta.ts2lean.additionalProof = 'Business.product';
          if (augmented) meta.ts2lean.leanFile = meta.ts2lean.leanFile.replace(/\.lean$/, '-interval.lean');
        }
        if (!verified) {
          const reason = diagnostic?.message ?? 'See ' + meta.ts2lean.artifacts;
          error(
            meta.file,
            meta.line,
            meta.name + ' (' + engine + '): ' + reason.slice(0, 600),
            meta.status === 'unsupported'
              ? 'UNSUPPORTED_PROOF'
              : meta.status === 'unavailable'
                ? 'LEAN_UNAVAILABLE'
                : 'LEAN_FAILED',
          );
        }
      }
      // Safety selects all top-level declarations. Only DOM owners were requested.
      if (safety) continue;
      // Imported lemmas are checked by the library as additional obligations.
      if (
        [...pending].some((p) => p.status !== 'verified') ||
        (!report.ok && group.every((x) => x.meta.status === 'verified'))
      )
        throw Error(report.diagnostics[0]?.message ?? 'Unverified additional ts2lean targets');
    } catch (e) {
      for (const { meta } of group) if (meta.status !== 'counterexample') meta.status = 'failed';
      error(relative(app, file.fileName), group[0].meta.line, engine + ': ' + e.message, 'LEAN_FAILED');
    }
  }
}
