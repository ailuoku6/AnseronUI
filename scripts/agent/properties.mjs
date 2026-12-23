import { SymbolFlags } from 'typescript/unstable/sync';
import * as ts from 'typescript/unstable/ast';
import { parseSource } from './syntax.mjs';
import {
  and,
  array,
  at,
  binary,
  bool,
  choose,
  conform,
  expect,
  field,
  flatten,
  guard,
  integer,
  leanType,
  leanValue,
  literal,
  max,
  pack,
  projection,
  record,
  requireProof as need,
} from './terms.mjs';
import { pageUpdates } from './state-proof.mjs';

function expression(text) {
  const { file, diagnostics } = parseSource('condition.ts', '(' + text + '\n)');
  const [st] = file.statements;
  need(
    !diagnostics.length &&
      file.statements.length === 1 &&
      ts.isExpressionStatement(st) &&
      ts.isParenthesizedExpression(st.expression),
    'expected one TypeScript expression',
  );
  return st.expression.expression;
}
const nativeTags = new Set(['assert', 'decreases', 'pure', 'modifies', 'lemma', 'ensures', 'external']);
export const tagsOf = (n, adapt) =>
  ts
    .getJSDocTags(n)
    .map(t => ({ tagName: t.tagName, comment: ts.getTextOfJSDocComment(t.comment) }))
    .filter((t) =>
      ['prove', 'domain', 'invariant', 'initial', 'unroll', 'length', 'requires'].includes(t.tagName.text) ||
      (adapt && nativeTags.has(t.tagName.text)),
    );
const asyncFn = (n) => n.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword);
function parameters(n) {
  need(
    !n.asteriskToken &&
      !n.typeParameters &&
      n.body &&
      !n.modifiers?.some(
        (m) =>
          ![ts.SyntaxKind.AsyncKeyword, ts.SyntaxKind.ExportKeyword, ts.SyntaxKind.DefaultKeyword].includes(
            m.kind,
          ),
      ),
    'ordinary function required',
  );
  return n.parameters.map((p) => {
    need(
      ts.isIdentifier(p.name) &&
        p.name.text !== 'result' &&
        !p.initializer &&
        !p.dotDotDotToken &&
        !p.questionToken,
      'required named parameters, result is reserved',
    );
    return p.name.text;
  });
}
const bounded = (s, name, limit) => {
  need(/^\d+$/.test(s) && Number(s) <= limit, '@' + name + ' must be an integer between 0 and ' + limit);
  return Number(s);
};
function options(tags) {
  const all = (name) =>
    tags
      .filter((t) => t.tagName.text === name)
      .map((t) => {
        need(typeof t.comment === 'string' && t.comment.trim(), 'missing @' + name + ' expression');
        return t.comment.trim();
      });
  const one = (name) => {
    const xs = all(name);
    need(xs.length <= 1, 'duplicate @' + name);
    return xs[0];
  };
  const domain = (one('domain') ?? '-' + max + ' ' + max).split(/\s+/);
  need(
    domain.length === 2 &&
      domain.every((x) => /^-?\d+$/.test(x) && Number.isSafeInteger(Number(x))) &&
      +domain[0] <= +domain[1],
    'expected ordered safe integers after @domain',
  );
  const length = one('length'),
    unroll = one('unroll');
  return {
    domain: domain.map(Number),
    claims: all('prove'),
    invariants: all('invariant'),
    requires: all('requires'),
    initial: one('initial'),
    length: length === undefined ? undefined : bounded(length, 'length', 64),
    unroll: unroll === undefined ? 8 : bounded(unroll, 'unroll', 32),
  };
}

function compile(fn, tags, checker, adapt) {
  const opts = options(tags);
  const native = adapt && opts.claims.some((s) => s.includes('=>') && ts.isArrowFunction(expression(s)));
  if (native && !opts.invariants.length && !opts.initial && opts.length === undefined &&
      !tags.some(t => t.tagName.text === 'domain')) {
    return {
      claims: opts.claims, requires: opts.requires, model: asyncFn(fn) ? 'async' : 'function',
      plan: { fn, native: true, unroll: tags.some(t => t.tagName.text === 'unroll') ? opts.unroll : undefined },
    };
  }
  const {
    domain: [lower, upper],
    claims,
    invariants,
    requires,
    initial,
    unroll,
  } = opts;
  const names = parameters(fn);
  const page = invariants.length && names.length === 0 ? pageUpdates(fn) : null;
  const stateful = invariants.length > 0;
  need(claims.length || stateful, 'missing @prove or @invariant');
  need(
    !stateful || (!asyncFn(fn) && !requires.length && (page ? !initial : names.length === 2 && initial)),
    'use @initial and (state, event) for reducers, or a zero-argument useState page',
  );
  need(stateful || !initial, '@initial needs @invariant');
  const checks = [],
    facts = new Set(),
    strings = new Map(),
    calls = new Set(),
    features = new Set();
  let budget = 16000;
  function spend() {
    need(--budget >= 0, 'symbolic expansion budget exceeded');
  }
  function check(path, term) {
    spend();
    checks.push(guard(path, term));
  }
  function str(s) {
    if (!strings.has(s)) strings.set(s, strings.size);
    return { kind: 'string', t: '(' + strings.get(s) + ' : Int)' };
  }
  function resolve(id, match) {
    const sym = checker?.getSymbolAtLocation(id);
    if (sym) {
      const target = sym.flags & SymbolFlags.Alias ? checker.getAliasedSymbol(sym) : sym;
      const decl = target.declarations?.map(d => d.resolve()).filter(d => d && match(d)) ?? [];
      if (
        decl.length === 1 &&
        !decl[0].getSourceFile().isDeclarationFile &&
        !decl[0].getSourceFile().fileName.includes('/node_modules/')
      )
        return decl[0];
      return;
    }
    if (checker) return;
    return id.getSourceFile().statements.find((d) => match(d) && d.name?.text === id.text);
  }
  // Collect scalar leaves first, then project the same shape from a Lean
  // product in a transition theorem. No user identifiers become Lean syntax.
  function input(types, prefix) {
    const vars = [],
      bounds = [];
    const scalar = (kind, limits) => {
      const value = { kind, limits, index: vars.length };
      vars.push(value);
      return value;
    };
    function shape(t, depth = 0) {
      spend();
      need(t && depth < 10, 'missing or recursive parameter type');
      if (t.kind === ts.SyntaxKind.NumberKeyword) return scalar('number', [lower, upper]);
      if (t.kind === ts.SyntaxKind.BooleanKeyword) return scalar('boolean');
      if (ts.isParenthesizedTypeNode(t)) return shape(t.type, depth + 1);
      if (ts.isTypeOperatorNode(t) && t.operator === ts.SyntaxKind.ReadonlyKeyword)
        return shape(t.type, depth + 1);
      if (ts.isTypeReferenceNode(t) && ts.isIdentifier(t.typeName)) {
        const name = t.typeName.text;
        if (checker && ['Promise', 'Array', 'ReadonlyArray'].includes(name))
          need(
            checker
              .getSymbolAtLocation(t.typeName)
              ?.declarations?.every((d) => /\/lib\.[^/]+\.d\.ts$/.test(d.path) && d.resolve()?.getSourceFile().isDeclarationFile),
            'expected standard ' + name,
          );
        if (name === 'Promise' && t.typeArguments?.length === 1) {
          need(asyncFn(fn) && depth === 0, 'Promise must be a direct async parameter');
          return {
            kind: 'promise',
            fulfilled: scalar('boolean'),
            value: shape(t.typeArguments[0], depth + 1),
          };
        }
        if (['Array', 'ReadonlyArray'].includes(name) && t.typeArguments?.length === 1)
          return list(t.typeArguments[0], depth);
        const ref = resolve(t.typeName, (n) => ts.isTypeAliasDeclaration(n) || ts.isInterfaceDeclaration(n));
        need(
          ref && !ref.typeParameters && !ref.heritageClauses && !t.typeArguments,
          'unknown or generic type ' + name,
        );
        return shape(ts.isTypeAliasDeclaration(ref) ? ref.type : ref, depth + 1);
      }
      if (ts.isTupleTypeNode(t)) return array(t.elements.map((x) => shape(x, depth + 1)));
      if (ts.isArrayTypeNode(t)) return list(t.elementType, depth);
      if (ts.isTypeLiteralNode(t) || ts.isInterfaceDeclaration(t)) {
        features.add('record');
        return record(
          t.members.map((m) => {
            need(
              ts.isPropertySignatureDeclaration(m) &&
                !m.questionToken &&
                ts.isIdentifier(m.name) &&
                m.name.text !== '__proto__',
              'required data fields only',
            );
            return [m.name.text, shape(m.type, depth + 1)];
          }),
        );
      }
      const choices = ts.isUnionTypeNode(t) ? t.types : [t];
      if (choices.every((c) => ts.isLiteralTypeNode(c) && ts.isStringLiteral(c.literal)))
        return scalar(
          'string',
          choices.map((c) => str(c.literal.text).t),
        );
      throw Error('Unsupported parameter type ' + t.getText());
    }
    function list(item, depth) {
      need(opts.length !== undefined, 'array parameters require @length N or tuple types');
      features.add('array');
      return { ...array(Array.from({ length: opts.length }, () => shape(item, depth + 1))), list: true };
    }
    const inputs = types.map((t) => shape(t));
    for (const v of vars) {
      const id = prefix ? projection(prefix, v.index, vars.length) : 'x' + v.index;
      v.id = id;
      v.t = v.kind === 'boolean' ? '(' + id + ' = true)' : id;
      if (v.kind === 'number') {
        [v.lo, v.hi] = v.limits;
        bounds.push('(' + v.lo + ' ≤ ' + id + ' ∧ ' + id + ' ≤ ' + v.hi + ')');
      }
      if (v.kind === 'string') bounds.push('(' + v.limits.map((s) => id + ' = ' + s).join(' ∨ ') + ')');
    }
    return { inputs, vars, bounds };
  }

  function evalExpr(e, env, path, stack) {
    spend();
    const ev = (n, p = path) => evalExpr(n, env, p, stack);
    const must = (t) => check(path, t);
    if (ts.isParenthesizedExpression(e)) return ev(e.expression);
    if (ts.isIdentifier(e) && env.has(e.text)) return env.get(e.text);
    if (ts.isNumericLiteral(e)) return literal(Number(e.text));
    if (ts.isStringLiteral(e)) return str(e.text);
    if (e.kind === ts.SyntaxKind.TrueKeyword || e.kind === ts.SyntaxKind.FalseKeyword)
      return bool(e.kind === ts.SyntaxKind.TrueKeyword ? 'True' : 'False');
    if (ts.isObjectLiteralExpression(e)) {
      const entries = new Map();
      for (const p of e.properties) {
        if (ts.isSpreadAssignment(p)) {
          const base = ev(p.expression);
          need(base.kind === 'record', 'only record spread');
          for (const [k, v] of base.fields) entries.set(k, v);
        } else {
          need(
            (ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) &&
              ts.isIdentifier(p.name) &&
              p.name.text !== '__proto__',
            'data fields only',
          );
          entries.set(p.name.text, ev(p.initializer ?? p.name));
        }
      }
      return record(entries);
    }
    if (ts.isArrayLiteralExpression(e)) return array(e.elements.map((x) => ev(x)));
    if (ts.isPropertyAccessExpression(e) && !e.questionDotToken) return field(ev(e.expression), e.name.text);
    if (ts.isElementAccessExpression(e) && !e.questionDotToken)
      return at(ev(e.expression), ev(e.argumentExpression), must);
    if (ts.isPrefixUnaryExpression(e)) {
      const x = ev(e.operand);
      if (e.operator === ts.SyntaxKind.MinusToken) return binary(literal(0), '-', x, must, facts);
      if (e.operator === ts.SyntaxKind.ExclamationToken) return bool('(¬ ' + expect(x, 'boolean') + ')');
    }
    if (ts.isBinaryExpression(e)) {
      const a = ev(e.left),
        op = e.operatorToken.getText();
      const p =
        op === '&&'
          ? [...path, expect(a, 'boolean')]
          : op === '||'
            ? [...path, '¬ ' + expect(a, 'boolean')]
            : path;
      return binary(a, op, ev(e.right, p), must, facts);
    }
    if (ts.isConditionalExpression(e)) {
      const c = expect(ev(e.condition), 'boolean');
      return choose(c, ev(e.whenTrue, [...path, c]), ev(e.whenFalse, [...path, '¬ ' + c]));
    }
    if (
      ts.isCallExpression(e) &&
      ts.isPropertyAccessExpression(e.expression) &&
      !e.questionDotToken &&
      !e.expression.questionDotToken
    ) {
      const method = e.expression.name.text;
      const source = ev(e.expression.expression);
      need(
        source.kind === 'promise' && ['then', 'catch'].includes(method) && asyncFn(stack.at(-1)),
        'Promise.then/catch on a typed async input',
      );
      const ok = expect(source.fulfilled, 'boolean');
      const handler = (arrow, success) => {
        need(
          arrow &&
            ts.isArrowFunction(arrow) &&
            !arrow.modifiers &&
            !arrow.typeParameters &&
            arrow.parameters.length <= (success ? 1 : 0),
          'pure callback, rejection reason cannot be read',
        );
        const next = new Map(env),
          p = arrow.parameters[0];
        if (p) {
          need(ts.isIdentifier(p.name) && !p.initializer && !p.dotDotDotToken, 'simple callback parameter');
          next.set(p.name.text, source.value);
        }
        const branch = [...path, success ? ok : '¬ ' + ok];
        const out = ts.isBlock(arrow.body)
          ? run(arrow.body, next, branch, [...stack, arrow])
          : evalExpr(arrow.body, next, branch, [...stack, arrow]);
        flatten(out);
        return out;
      };
      need(
        e.arguments.length === 1 || (method === 'then' && e.arguments.length === 2),
        'expected Promise callbacks',
      );
      features.add(method);
      const value = method === 'then' ? handler(e.arguments[0], true) : source.value;
      const reject = method === 'then' ? e.arguments[1] : e.arguments[0];
      if (!reject) return { ...source, value };
      return { kind: 'promise', fulfilled: bool('True'), value: choose(ok, value, handler(reject, false)) };
    }
    if (ts.isCallExpression(e) && ts.isIdentifier(e.expression) && !e.questionDotToken && !e.typeArguments) {
      const name = e.expression.text;
      need(
        !env.has(name) && stack.length,
        'calls require statically resolved function declarations in the program',
      );
      const callee = resolve(e.expression, ts.isFunctionDeclaration);
      if (stack.includes(callee)) features.add('recursion');
      need(callee && ts.isSourceFile(callee.parent) && !asyncFn(callee), 'unresolved or impure call ' + name);
      calls.add(callee.name.text);
      const args = e.arguments.map((x) => ev(x));
      if (stack.filter((d) => d === callee).length > unroll) {
        check(path, 'False');
        // This cut is usable only if Lean proves the path unreachable.
        return literal(0);
      }
      need(stack.length < 64, 'call depth');
      const params = parameters(callee);
      need(params.length === args.length, 'arity mismatch');
      const inner = new Map(params.map((n, i) => [n, args[i]]));
      return run(callee.body, inner, path, [...stack, callee]);
    }
    throw Error('Unsupported expression ' + e.getText().slice(0, 120));
  }

  // Each frame represents one execution path. Abrupt completions bypass
  // the remaining statements. Lexical blocks release their own bindings.
  function run(body, env, path, stack) {
    const evaluate = (e, f) => {
      // A promise callback can run after a subsequent let assignment.
      // Do not freeze a mutable closure at the point of registration.
      if (f.mutable.size) {
        function rejectCapture(node, delayed = false) {
          const callback = delayed || ts.isArrowFunction(node);
          if (callback && ts.isIdentifier(node))
            need(!f.mutable.has(node.text), 'mutable callback capture ' + node.text);
          node.forEachChild((child) => rejectCapture(child, callback));
        }
        rejectCapture(e);
      }
      return evalExpr(e, f.env, f.path, stack);
    };
    const branch = (f, c) => ({
      ...f,
      path: [...f.path, c],
      env: new Map(f.env),
      mutable: new Set(f.mutable),
    });
    function value(e, f, done) {
      if (!ts.isAwaitExpression(e)) return [done(f, evaluate(e, f))];
      const v = evaluate(e.expression, f);
      need(asyncFn(stack.at(-1)) && v.kind === 'promise', 'await a typed Promise input');
      features.add('await');
      const ok = expect(v.fulfilled, 'boolean');
      return [done(branch(f, ok), v.value), { ...branch(f, '¬ ' + ok), raised: true }];
    }
    function declare(list, f) {
      need(
        list.declarations.length === 1 &&
          !(list.flags & ts.NodeFlags.Using) &&
          list.flags & (ts.NodeFlags.Let | ts.NodeFlags.Const),
        'use individual const/let declarations',
      );
      const d = list.declarations[0];
      need(
        ts.isIdentifier(d.name) && d.initializer && !f.env.has(d.name.text),
        'initialized locals without shadowing',
      );
      return value(d.initializer, f, (next, x) => {
        next.env.set(d.name.text, x);
        if (list.flags & ts.NodeFlags.Let) next.mutable.add(d.name.text);
        return next;
      });
    }
    function assign(e, f) {
      const unary = ts.isPostfixUnaryExpression(e) || ts.isPrefixUnaryExpression(e);
      const left = unary ? e.operand : ts.isBinaryExpression(e) ? e.left : null;
      need(left && ts.isIdentifier(left) && f.mutable.has(left.text), 'assign only to a local let');
      const op = unary ? ts.tokenToString(e.operator) : e.operatorToken.getText();
      need(['++', '--', '+=', '-=', '*=', '/=', '%=', '='].includes(op), 'local assignment operator');
      const v = unary ? literal(1) : evaluate(e.right, f);
      f.env.set(
        left.text,
        op === '=' ? v : binary(f.env.get(left.text), op[0], v, (t) => check(f.path, t), facts),
      );
      return f;
    }
    function scoped(frames, before) {
      for (const f of frames)
        for (const name of f.env.keys())
          if (!before.has(name)) {
            f.env.delete(name);
            f.mutable.delete(name);
          }
      return frames;
    }
    function loop(s, f, remaining) {
      spend();
      const c = expect(evaluate(s.condition ?? s.expression, f), 'boolean');
      const out = [branch(f, '¬ ' + c)];
      if (remaining === 0) {
        check(f.path, '¬ ' + c);
        return out;
      }
      if (c === 'False') return out;
      if (c === 'True') out.length = 0;
      for (const next of exec(s.statement, branch(f, c))) {
        if (next.ret || next.raised) {
          out.push(next);
          continue;
        }
        if (s.incrementor) assign(s.incrementor, next);
        out.push(...loop(s, next, remaining - 1));
      }
      return out;
    }
    function exec(s, f) {
      spend();
      if (f.ret || f.raised) return [f];
      if (ts.isBlock(s)) {
        const before = new Set(f.env.keys());
        let frames = [f];
        for (const stmt of s.statements) frames = frames.flatMap((a) => exec(stmt, a));
        return scoped(frames, before);
      }
      if (ts.isVariableStatement(s)) return declare(s.declarationList, f);
      if (ts.isExpressionStatement(s)) return [assign(s.expression, f)];
      if (ts.isReturnStatement(s) && s.expression)
        return value(s.expression, f, (a, x) => ({ ...a, ret: x }));
      if (ts.isIfStatement(s)) {
        const c = expect(evaluate(s.expression, f), 'boolean');
        const other = branch(f, '¬ ' + c);
        return [
          ...exec(s.thenStatement, branch(f, c)),
          ...(s.elseStatement ? exec(s.elseStatement, other) : [other]),
        ];
      }
      if (ts.isTryStatement(s)) {
        need(
          s.catchClause && !s.catchClause.variableDeclaration && !s.finallyBlock,
          'use try/catch without a binding or finally',
        );
        return exec(s.tryBlock, f).flatMap((a) =>
          a.raised ? exec(s.catchClause.block, { ...a, raised: false }) : [a],
        );
      }
      if (ts.isForOfStatement(s)) {
        const xs = evaluate(s.expression, f);
        need(
          !s.awaitModifier &&
            xs.kind === 'array' &&
            ts.isVariableDeclarationList(s.initializer) &&
            s.initializer.flags & ts.NodeFlags.Const,
          'for (const item of array)',
        );
        const d = s.initializer.declarations[0];
        need(ts.isIdentifier(d.name) && !f.env.has(d.name.text), 'simple loop binding');
        let frames = [f];
        for (const x of xs.items)
          frames = frames.flatMap((a) => {
            if (a.ret || a.raised) return [a];
            a.env.set(d.name.text, x);
            const results = exec(s.statement, a);
            for (const r of results) r.env.delete(d.name.text);
            return results;
          });
        features.add('for-of');
        return frames;
      }
      if (ts.isForStatement(s) || ts.isWhileStatement(s)) {
        features.add('unroll');
        const before = new Set(f.env.keys());
        if (ts.isForStatement(s)) {
          need(
            s.condition && s.initializer && ts.isVariableDeclarationList(s.initializer),
            'for loop requires a local initializer and condition',
          );
          const init = declare(s.initializer, f);
          need(init.length === 1, 'await in for initializer');
        }
        return scoped(loop(s, f, unroll), before);
      }
      throw Error('Unsupported statement ' + s.getText().slice(0, 100));
    }
    const frames = exec(body, { env: new Map(env), path, mutable: new Set() });
    const returns = [];
    for (const frame of frames) {
      if (frame.raised) {
        check(frame.path, 'False');
        continue;
      }
      need(frame.ret, 'every path must return, await rejections need a catch');
      returns.push(frame);
    }
    need(returns.length, 'missing result');
    return returns
      .slice(0, -1)
      .reduceRight((rest, f) => choose(and(f.path.slice(path.length)), f.ret, rest), returns.at(-1).ret);
  }

  const contract = (lines, env, path = []) =>
    lines.map((text) => expect(evalExpr(expression(text), env, path, []), 'boolean'));
  const proveBy = (facts, indent = '  ') =>
    [
      ...[...facts].map((t, i) => 'have mul' + i + ' := ' + t + ' (by omega) (by omega)'),
      '(try unfold Business.remainder) <;> first | omega | (split <;> omega) | grind',
    ].join('\n' + indent);
  function ordinary() {
    const { vars, inputs, bounds } = input(fn.parameters.map((p) => p.type));
    const env = new Map(names.map((n, i) => [n, inputs[i]]));
    const assumptions = contract(requires, env);
    const validity = checks.splice(0);
    let result = run(fn.body, env, [], [fn]);
    if (asyncFn(fn) && result.kind === 'promise') {
      check([], expect(result.fulfilled, 'boolean'));
      result = result.value;
    }
    flatten(result);
    env.set('result', result);
    const goals = contract(claims, env);
    const params = vars.map((v) => '(' + v.id + ' : ' + leanType(v) + ')').join(' ');
    const obligation = and([...checks, ...goals]);
    const conclusion = and([...validity, guard(assumptions, obligation)]);
    const header = params + ' : ' + [...bounds, conclusion].join(' → ');
    return header + ' := by\n  intros\n  ' + proveBy(facts);
  }
  const tupleType = (vars) => vars.map(leanType).join(' × ');
  const resultTuple = (v) => pack(flatten(v).map(leanValue));
  function history() {
    const stateName = page?.name ?? names[0];
    const st = input([page?.type ?? fn.parameters[0].type], '_s');
    const shape = st.inputs[0];
    // A captured render value need not equal the state when the update runs.
    // Include all snapshots in the domain, even if some are unreachable.
    const snapshot = page?.captured ? input([page.type], '_e.2') : null;
    const eventId = snapshot ? '_e.1' : '_e';
    const action = page
      ? {
          vars: [integer(eventId), ...(snapshot?.vars ?? [])],
          bounds: [
            '(0 ≤ ' + eventId + ' ∧ ' + eventId + ' < ' + page.handlers.length + ')',
            ...(snapshot?.bounds ?? []),
          ],
        }
      : input([fn.parameters[1].type], '_e');
    need(st.vars.length && action.vars.length, 'non-empty state and event');
    const stateEnv = new Map([[stateName, shape]]);
    const rules = contract(invariants, stateEnv);
    const inv = and([...st.bounds, ...checks.splice(0), ...rules]);
    const init = conform(evalExpr(page?.initial ?? expression(initial), new Map(), [], []), shape);
    const initialChecks = checks.splice(0);
    const env = new Map(stateEnv);
    let result;
    if (page) {
      env.set('event', integer(eventId, 0, page.handlers.length - 1));
      const outputs = page.handlers.map(({ value, param }, i) => {
        const p = ['(' + eventId + ' = ' + i + ')'];
        const scope = new Map(snapshot ? [[stateName, snapshot.inputs[0]]] : []);
        if (param) scope.set(param, shape);
        return conform(
          ts.isBlock(value) ? run(value, scope, p, [fn]) : evalExpr(value, scope, p, [fn]),
          shape,
        );
      });
      result = outputs.reduceRight((other, x, i) => choose('(' + eventId + ' = ' + i + ')', x, other));
    } else {
      env.set(names[1], action.inputs[0]);
      result = conform(run(fn.body, env, [], [fn]), shape);
    }
    env.set('result', result);
    const goals = contract(claims, env);
    const safe = and([...checks, ...goals]);
    const s = tupleType(st.vars),
      e = tupleType(action.vars);
    const lambda = '(fun (_s : ' + s + ') (_e : ' + e + ') => ';
    const prefix = initialChecks.length ? '(' + and(initialChecks) + ') ∧ ' : '';
    return (
      ' :\n    ' +
      prefix +
      '(∀ events : List (' +
      e +
      '), (∀ _e ∈ events, ' +
      and(action.bounds) +
      ') →\n' +
      '      Business.trace (fun (_s : ' +
      s +
      ') => ' +
      inv +
      ')\n        ' +
      lambda +
      resultTuple(result) +
      ')\n        ' +
      lambda +
      safe +
      ')\n        ' +
      resultTuple(init) +
      ' events) := by\n' +
      (initialChecks.length ? '  constructor\n  · decide\n' : '') +
      '  apply Business.history _ (fun (_e : ' +
      e +
      ') => ' +
      and(action.bounds) +
      ')\n' +
      '  · decide\n  · intro _s _e hState hEvent\n    ' +
      proveBy(facts, '    ')
    );
  }
  const model = page ? 'page' : stateful ? 'reducer' : asyncFn(fn) ? 'async' : 'function';
  const info = {
    ...opts, model,
    capturesSnapshot: page?.captured,
    events: page?.handlers.map((h) => h.label),
    ...(stateful ? { history: 'all finite event sequences' } : {}),
  };
  if (adapt) {
    const constrained = stateful || opts.length !== undefined || tags.some(t => t.tagName.text === 'domain');
    const shapes = constrained ? input(page ? [page.type] : fn.parameters.map(p => p.type)).inputs : [];
    const plan = adapt({fn, opts, page, shapes, names, resolve, expression});
    if (plan) return { ...info, calls: plan.calls, features: [...features], plan };
    // A local compatibility proof cannot discharge extra ts2lean annotations.
    need(!native && !tags.some(t => nativeTags.has(t.tagName.text)), 'unsupported domain for a ts2lean contract');
    function checkBody(n) {
      need(!tagsOf(n, adapt).length, 'statement contracts require ts2lean');
      n.forEachChild(checkBody);
    }
    checkBody(fn.body);
  }
  const statement = stateful ? history() : ordinary();
  need(statement.length < 500000, 'generated proof too large');
  return {
    statement,
    ...info,
    calls: [...calls],
    features: [...features],
  };
}

export function properties(file, checker, adapt) {
  const results = [];
  function inspect(n) {
    const tags = tagsOf(n, adapt);
    if (tags.length) {
      const line = file.getLineAndCharacterOfPosition(n.getStart()).line + 1;
      try {
        need(
          ts.isFunctionDeclaration(n) && n.parent === file && n.name,
          'contracts need a top-level function declaration',
        );
        results.push({ line, name: n.name.text, ...compile(n, tags, checker, adapt) });
      } catch (e) {
        results.push({ line, name: n.name?.getText(), error: e.message });
      }
      return;
    }
    n.forEachChild(inspect);
  }
  inspect(file);
  return results;
}
