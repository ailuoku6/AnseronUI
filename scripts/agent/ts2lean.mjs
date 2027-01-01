import * as ts from 'typescript/unstable/ast';
import { defineRules, verify, version } from 'ts2lean';
import { spawnSync } from 'node:child_process';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { max, requireProof as need } from './terms.mjs';

export const engine = 'ts2lean@' + version;
const edit = (node, text) => [node.getStart(), node.end, text];
const proofTags = new Set(['domain', 'length', 'unroll', 'initial', 'invariant', 'requires', 'prove']);

// Translate the application's shorthand, preserving the domain of every leaf.
// Keep the original source for functions, including large domains and arrays.
export function adaptContract({ fn, opts, shapes, names, page, resolve, expression }) {
  const [lo, hi] = opts.domain;
  const bounded = lo !== -max || hi !== max;
  const bounds = [],
    events = [],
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
  if (leaves > 64 || (invariant && !/^[a-zA-Z_$][\w$]*$/.test(name))) return;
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
  if (!invariant) {
    const arrows = opts.claims.map(c => ts.isArrowFunction(expression(c)));
    need(arrows.every(a => a === arrows[0]), 'use one @prove syntax per declaration');
    return {fn, syntax:arrows[0]?'arrow':'expression', calls:[...calls], callees:seen, product, unroll:opts.unroll};
  }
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
  const requirements = [...bounds, ...opts.requires, ...opts.invariants];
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
    syntax: 'arrow',
    calls: [...calls],
    unroll: opts.unroll,
    extra,
    product: false,
    contract: guard ? undefined : contract,
    target: guard ? prefix + 'step' : name,
    init,
  };
}

// History annotations apply to a reducer as an induction target, not to
// arbitrary calls to its implementation. The symbolic selector skips
// annotated siblings, so expose just those local bodies needed by callers.
function reducerDependencies(group, contracts) {
  return new Set(contracts.flatMap(({plan}) =>
    plan?.init && group.some(x => x.plan.callees?.has(plan.fn)) ? [plan.fn] : []));
}

function projectSource(file, group, contracts, reducers) {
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
    if (reducers.size) {
      if (reducers.has(fn)) {
        for (const t of tags) if (proofTags.has(t.tagName.text))
          edits.push(edit(t.tagName, 'anseronui_' + t.tagName.text));
      }
      continue;
    }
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
      extra.push(...active.plan.extra);
    }
  }
  let source = file.text;
  for (const [start, end, replacement] of edits.sort((a, b) => b[0] - a[0]))
    source = source.slice(0, start) + replacement + source.slice(end);
  return source + '\n' + extra.join('\n') + '\n';
}

export function leanBinary(sdk, formal) {
  const local = join(sdk, '.verification/lean/bin/lean');
  // elan selects toolchains by cwd. ts2lean launches Lean from the app.
  return existsSync(local)
    ? local
    : spawnSync('elan', ['which', 'lean'], { cwd: formal, encoding: 'utf8' }).stdout?.trim() || 'lean';
}

export function writeProject(project, files, options) {
  const { extends: parent, baseUrl, ...settings } = options;
  writeFileSync(project, JSON.stringify({
    extends: parent, files, include: [],
    compilerOptions: { target: 'es2022', skipLibCheck: true, types: [], ...settings },
  }, null, 2));
}

export async function verifyContracts({ batches, options, app, bin, dir, error, result }) {
  for (const [i, { file, group, contracts, safety }] of batches.entries()) {
    const out = join(dir, 'ts2lean', String(i));
    mkdirSync(out, { recursive: true });
    const { unroll, product, native, init } = group[0].plan;
    const project = join(out, 'tsconfig.json');
    const reducers = safety ? new Set() : reducerDependencies(group, contracts);
    const direct =
      (!native && !init && !reducers.size) || safety ||
      (unroll === undefined && group.length === contracts.length && group.every((x) => x.plan.native));
    const input = direct ? file.fileName : join(out, basename(file.fileName));
    try {
      if (!direct) writeFileSync(input, projectSource(file, group, contracts, reducers));
      writeProject(project, [input], options);
      const report = await verify({
        command: safety ? 'safety' : 'check',
        lean: bin,
        project,
        files: [input],
        out,
        ...(!native && !safety ? {symbolic: defineRules({
          mode:'symbolic', apiVersion:1, id:product?'anseronui.interval':'anseronui.application',
          rules:group.map(({meta,plan},j)=>({
            id:'property'+j, file:input, name:plan.target ?? meta.name,
            syntax:plan.syntax, initial:plan.init, unroll:plan.unroll,
          })),
        })} : {unroll, ...(safety ? { checks: ['resourceLifecycle'] } : {})}),
      });
      if (product) {
        (result.extensions ??= []).push({
          id:'anseronui.interval', apiVersion:1, provider:'ts2lean', providerVersion:version,
          status:report.ok?'verified':'unknown', backend:'defineRules', artifacts:relative(app,report.artifacts),
          theorems:report.proofs.reduce((n,p)=>n+(p.theorems?.length??0),0),
        });
      }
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
          symbolic:p.symbolic, input:direct?'source':'adapted',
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
        const verified =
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
        if (product && p.theorems?.includes('RuleCert.product_range'))
          meta.ts2lean.additionalProof = 'RuleCert.product_range';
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
