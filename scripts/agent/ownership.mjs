import * as ts from 'typescript/unstable/ast';

const line = (n) => n.getSourceFile().getLineAndCharacterOfPosition(n.getStart()).line + 1;
const decl = (checker, n) => checker.getSymbolAtLocation(n)?.declarations?.[0]?.resolve();
const same = (checker, n, d) => n && ts.isIdentifier(n) && decl(checker, n) === d;
const property = (n, key) => n && ts.isPropertyAccessExpression(n) && n.name.text === key;
const assignment = (n) => n && ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken;
const call = (n) => n && ts.isCallExpression(n);
const fn = (n) => n && (ts.isArrowFunction(n) || ts.isFunctionExpression(n));
const expr = (n) => (ts.isExpressionStatement(n) ? n.expression : n);
const statements = (n) => (ts.isBlock(n) ? [...n.statements] : [n]);
function parent(n, test) {
  for (let a = n.parent; a; a = a.parent) if (test(a)) return a;
}
const enclosing = (n) => parent(n, ts.isFunctionLikeDeclaration);
function nodes(n, test, descend = true) {
  const result = [];
  function visit(x) {
    if (test(x)) result.push(x);
    if (descend || x === n || !ts.isFunctionLikeDeclaration(x)) x.forEachChild(visit);
  }
  visit(n);
  return result;
}
const tag = (d, name) => ts.getJSDocTags(d).find((t) => t.tagName.text === name);
const annotation = (t) => ts.getTextOfJSDocComment(t.comment)?.trim();
const fail = (meta, code, at, why, claim) => ({
  ...meta,
  witness: { index: 0, code, line: line(at), detail: why },
  statement: ': ' + claim + ' := by decide',
});

// A consumer with source must actually dispose its parameter. Never trust a
// contradictory annotation on a function whose body is available.
export function transferContract(d, checker) {
  const method = annotation(tag(d, 'consumes'));
  const unknown = {
    unknown: '@consumes requires a single parameter and its unconditional synchronous release',
  };
  if (
    d.parameters?.length !== 1 ||
    d.parameters[0].initializer ||
    d.parameters[0].dotDotDotToken ||
    !ts.isIdentifier(d.parameters[0].name) ||
    d.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword) ||
    d.asteriskToken
  )
    return unknown;
  if (d.body) {
    const body = statements(d.body);
    const release = expr(body[0] ?? d);
    if (body.length !== 1 || !call(release) || release.questionDotToken || release.arguments.length)
      return unknown;
    const target = release.expression;
    if (method && (!property(target, method) || target.questionDotToken)) return unknown;
    if (!same(checker, method ? target.expression : target, d.parameters[0])) return unknown;
  }
  return { consume: method ? 'method.' + method : 'call' };
}

function cleanup(setup) {
  if (!ts.isBlock(setup.body)) return fn(setup.body) ? setup.body : undefined;
  const exits = nodes(setup.body, (n) => ts.isReturnStatement(n) || ts.isThrowStatement(n), false);
  const last = setup.body.statements.at(-1);
  return exits.length === 1 && last === exits[0] && ts.isReturnStatement(last) && fn(last.expression)
    ? last.expression
    : undefined;
}

function recurring(ctx, setup, sites) {
  const { owners, checker, calls, effects, handled, issues } = ctx;
  if (!effects.has(setup) || sites.length !== 1 || calls.get(sites[0]).release !== 'clearTimeout') return;
  const start = sites[0],
    set = start.parent;
  if (!assignment(set) || !ts.isIdentifier(set.left) || !ts.isIdentifier(start.arguments[0])) return;
  const handle = decl(checker, set.left),
    tick = decl(checker, start.arguments[0]);
  if (
    !handle ||
    !tick ||
    !ts.isVariableDeclaration(handle) ||
    !ts.isVariableDeclaration(tick) ||
    enclosing(handle) !== setup ||
    enclosing(tick) !== setup ||
    !fn(tick.initializer)
  )
    return;
  const loop = tick.initializer,
    nested = owners.get(loop);
  if (nested?.length !== 1 || calls.get(nested[0]).release !== 'clearTimeout') return;
  const repeat = nested[0],
    write = repeat.parent,
    stop = cleanup(setup);
  const meta = {
    name: handle.name.text,
    model: 'recurring',
    line: line(setup),
    sites: [line(start), line(repeat)],
  };
  const refs = nodes(setup.body, (n) => same(checker, n, handle));
  const uses = nodes(setup.body, (n) => same(checker, n, tick));
  if (
    !assignment(write) ||
    !same(checker, write.left, handle) ||
    !same(checker, repeat.arguments[0], tick) ||
    !ts.isExpressionStatement(set.parent) ||
    set.parent.parent !== setup.body ||
    !ts.isExpressionStatement(write.parent) ||
    write.parent.parent !== loop.body ||
    loop.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword) ||
    setup.body.statements.some(
      (s) => s !== set.parent && s !== setup.body.statements.at(-1) && !ts.isVariableStatement(s),
    ) ||
    uses.some((n) => ![tick.name, start.arguments[0], repeat.arguments[0]].includes(n)) ||
    refs.some((n) => ![handle.name, set.left, write.left].includes(n) && enclosing(n) !== stop) ||
    setup.body.statements.indexOf(set.parent) !== setup.body.statements.length - (stop ? 2 : 1)
  )
    return;
  handled.add(setup);
  handled.add(loop);
  const close = stop && statements(stop.body).map(expr);
  if (!stop)
    return issues.push(
      fail(meta, 'POLL_NOT_CANCELLED', start, 'pending tick on teardown', 'Ownership.execute 1 [] ≠ some 0'),
    );
  if (
    close.length !== 1 ||
    !calls.get(close[0])?.clear ||
    !same(checker, close[0].arguments[0], handle) ||
    close[0].questionDotToken ||
    stop.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword)
  )
    return issues.push({ ...meta, reason: 'Expected synchronous cancellation of the current tick' });
  issues.push({
    ...meta,
    cleanup: line(stop),
    statement: ': Ownership.Clean [[.fire,.put]] [.drop] 1 := Ownership.recurring _ (by decide)',
  });
}

function storage(ctx, site) {
  const p = site.parent;
  let target;
  if (assignment(p) && p.right === site) target = p.left;
  else if (
    call(p) &&
    ts.isPropertyAccessExpression(p.expression) &&
    p.arguments.at(-1) === site &&
    ['push', 'set', 'add'].includes(p.expression.name.text)
  )
    target = p.expression.expression;
  else return;
  const ref = property(target, 'current'),
    id = ref ? target.expression : target;
  if (!ts.isIdentifier(id)) return;
  const d = decl(ctx.checker, id);
  if (!d || !ts.isVariableDeclaration(d) || !d.initializer || !(d.parent.flags & ts.NodeFlags.Const)) return;
  if (ref && !ctx.calls.get(d.initializer)?.ref) return;
  const init = ref ? d.initializer.arguments[0] : d.initializer;
  if (!init) return;
  if (ts.isNewExpression(init) && !decl(ctx.checker, init.expression)?.getSourceFile().isDeclarationFile)
    return;
  const kind =
    ts.isArrayLiteralExpression(init) && !init.elements.length
      ? 'array'
      : ts.isNewExpression(init) &&
          !init.arguments?.length &&
          ['Map', 'Set'].includes(init.expression.getText())
        ? init.expression.getText()
        : ref && init.kind === ts.SyntaxKind.NullKeyword
          ? 'slot'
          : undefined;
  if (
    !kind ||
    (kind === 'slot'
      ? !assignment(p)
      : !call(p) || p.expression.name.text !== { Map: 'set', Set: 'add', array: 'push' }[kind])
  )
    return;
  return { d, ref, kind };
}

function lifecycle(ctx, group) {
  const { checker, calls, effects } = ctx;
  const { d, ref, kind, sites } = group;
  const component = enclosing(d);
  const meta = {
    model: kind === 'slot' ? 'ref' : 'collection',
    name: d.name.text,
    container: kind,
    line: line(d),
    sites: sites.map(line),
  };
  const unsupported = (reason) => ({ ...meta, reason });
  if (!component || !ts.isBlock(component.body) || d.parent.parent.parent !== component.body)
    return unsupported('Expected a component-local owner');
  const match = (n) => (ref ? property(n, 'current') && same(checker, n.expression, d) : same(checker, n, d));
  const api = calls.get(sites[0]);
  if (!ref && (sites.some((s) => !effects.has(enclosing(s))) || new Set(sites.map(enclosing)).size !== 1))
    return unsupported('Storage shared across renders must use useRef');
  if (!api.release || sites.some((s) => calls.get(s).release !== api.release || s.questionDotToken))
    return unsupported('Mixed or optional acquisitions');
  const releases = (c, test) => {
    if (!call(c)) return false;
    if (api.release === 'clearTimeout')
      return calls.get(c)?.clear && c.arguments.length === 1 && test(c.arguments[0]);
    if (c.arguments.length) return false;
    return api.release === 'call'
      ? test(c.expression)
      : property(c.expression, api.release.slice(7)) && test(c.expression.expression);
  };
  const close = (n) => {
    const x = expr(n);
    if (releases(x, match))
      return api.release === 'clearTimeout' || !!x.questionDotToken || !!x.expression.questionDotToken;
    if (!ts.isIfStatement(n) || n.elseStatement) return false;
    const b = n.expression;
    return (
      (match(b) ||
        (ts.isBinaryExpression(b) &&
          match(b.left) &&
          ['!==', '!='].includes(b.operatorToken.getText()) &&
          b.right.kind === ts.SyntaxKind.NullKeyword)) &&
      statements(n.thenStatement).length === 1 &&
      releases(expr(statements(n.thenStatement)[0]), match)
    );
  };
  const reset = (n) => {
    const x = expr(n);
    return (
      assignment(x) &&
      match(x.left) &&
      (kind === 'slot'
        ? x.right.kind === ts.SyntaxKind.NullKeyword
        : kind === 'array' && ts.isArrayLiteralExpression(x.right) && !x.right.elements.length)
    );
  };
  const clear = (n) => {
    const x = expr(n);
    return (
      reset(n) ||
      (call(x) && property(x.expression, 'clear') && match(x.expression.expression) && !x.arguments.length)
    );
  };
  const drains = (n) => {
    if (!ts.isForOfStatement(n) || n.awaitModifier || !ts.isVariableDeclarationList(n.initializer))
      return false;
    const it = n.initializer.declarations[0],
      source = n.expression;
    const correct =
      kind === 'Map'
        ? call(source) && property(source.expression, 'values') && match(source.expression.expression)
        : match(source);
    return (
      correct &&
      statements(n.statement).length === 1 &&
      releases(expr(statements(n.statement)[0]), (id) => same(checker, id, it))
    );
  };
  const cleanups = [];
  for (const [setup] of effects) {
    if (enclosing(setup) !== component || (!ref && setup !== enclosing(sites[0]))) continue;
    const deps = setup.parent.arguments[1];
    if (
      !deps ||
      !ts.isArrayLiteralExpression(deps) ||
      deps.elements.length ||
      setup.parent.parent.parent !== component.body
    )
      continue;
    const stop = cleanup(setup);
    if (stop && nodes(stop.body, match).length) cleanups.push(stop);
  }
  if (cleanups.length > 1) return unsupported('Multiple cleanup owners');
  const stop = cleanups[0],
    tail = stop ? statements(stop.body) : [];
  if (
    stop &&
    (stop.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword) ||
      tail.some((s) => ts.isReturnStatement(s) || ts.isThrowStatement(s)))
  )
    return unsupported('Conditional or asynchronous teardown');
  if (stop) {
    const setup = enclosing(stop);
    // A throwing setup cannot be assumed to have registered its cleanup.
    if (
      ts.isBlock(setup.body) &&
      setup.body.statements.slice(0, -1).some((st) => {
        const a = expr(st);
        return (
          !(assignment(a) && property(a.left, 'current') && a.right.kind === ts.SyntaxKind.TrueKeyword) &&
          !(sites.length === 1 && sites[0].parent === a)
        );
      })
    )
      return unsupported('Setup can exit before installing the cleanup');
  }
  const index = tail.findIndex(kind === 'slot' ? close : drains);
  const disposed = index >= 0 && (kind === 'slot' || (tail[index + 1] && clear(tail[index + 1])));
  const ops = [],
    observed = new Set();
  if (ref && nodes(component.body, (n) => same(checker, n, d) && n !== d.name && !match(n.parent)).length)
    return unsupported('Ref object escapes its component');
  const mark = (n) => nodes(n, match).forEach((x) => observed.add(x));
  if (index >= 0) {
    mark(tail[index]);
    if (tail[index + 1] && clear(tail[index + 1])) mark(tail[index + 1]);
    if (
      tail
        .slice(0, index)
        .some((n) => !assignment(expr(n)) || expr(n).right.kind !== ts.SyntaxKind.FalseKeyword)
    )
      return unsupported('Possible early exit before teardown');
  }
  for (const site of sites) {
    const action = enclosing(site);
    if (
      site.arguments.some((arg) => nodes(arg, match).length && !(api.release === 'clearTimeout' && fn(arg)))
    )
      return unsupported('Collection or slot captured by a resource');
    const store = site.parent;
    if (action === component || !action || action === stop || !ts.isExpressionStatement(store.parent))
      return unsupported('Expected direct callback registration');
    if (call(store) && (store.questionDotToken || store.arguments.length !== (kind === 'Map' ? 2 : 1)))
      return unsupported('Dynamic collection update');
    mark(assignment(store) ? store.left : store.expression.expression);
    const preceding = nodes(
      action.body,
      (n) => ts.isAwaitExpression(n) && n.getStart() < site.getStart(),
      false,
    );
    if (
      nodes(action.body, (n) => ts.isAwaitExpression(n) && n.getStart() > site.end, false).length &&
      parent(site, (n) => ts.isForOfStatement(n) || ts.isForStatement(n) || ts.isWhileStatement(n))
    )
      return unsupported('A later loop iteration may resume after cleanup');
    const delayed = preceding.length || (fn(action) && call(action.parent) && !effects.has(action));
    if (delayed) {
      const last = preceding.at(-1)?.end ?? action.body.pos;
      const fenced = nodes(
        action.body,
        (n) => ts.isIfStatement(n) && n.end <= site.getStart() && n.getStart() >= last,
        false,
      ).some((n) => {
        const x = n.expression;
        if (
          !ts.isPrefixUnaryExpression(x) ||
          x.operator !== ts.SyntaxKind.ExclamationToken ||
          !property(x.operand, 'current') ||
          !ts.isIdentifier(x.operand.expression) ||
          !ts.isReturnStatement(n.thenStatement) ||
          n.parent !== store.parent.parent
        )
          return false;
        const guard = decl(checker, x.operand.expression);
        return (
          guard &&
          calls.get(guard.initializer)?.ref &&
          guard.initializer.arguments[0]?.kind === ts.SyntaxKind.TrueKeyword &&
          nodes(component.body, (y) => same(checker, y, guard) && y !== guard.name).every((y) => {
            if (!property(y.parent, 'current')) return false;
            const op = y.parent.parent;
            return (
              !assignment(op) ||
              op.left !== y.parent ||
              (enclosing(op) === stop && op.right.kind === ts.SyntaxKind.FalseKeyword)
            );
          }) &&
          tail.slice(0, index).some((s) => {
            const a = expr(s);
            return (
              assignment(a) &&
              property(a.left, 'current') &&
              same(checker, a.left.expression, guard) &&
              a.right.kind === ts.SyntaxKind.FalseKeyword
            );
          })
        );
      });
      if (!fenced)
        return fail(
          meta,
          'LATE_REGISTRATION',
          site,
          'registration may resume after teardown',
          'Ownership.resumed false false = none',
        );
      meta.fenced = true;
    }
    if (kind === 'slot') {
      const block = store.parent.parent;
      if (!ts.isBlock(block)) return unsupported('Conditional ref replacement');
      const before = block.statements.slice(0, block.statements.indexOf(store.parent));
      const previous = before.findLastIndex(close);
      if (previous < 0)
        return fail(
          meta,
          'REF_OVERWRITE',
          site,
          'repeated writes lose the prior handle',
          'Ownership.execute 0 [.put,.put] = none',
        );
      if (
        before
          .slice(previous + 1)
          .some((x) => nodes(x, match).length || nodes(x, ts.isAwaitExpression).length)
      )
        return unsupported('Interleaved ref mutation');
      mark(before[previous]);
      ops.push('[.drop,.put]');
    } else {
      if (kind === 'Map') {
        const b = store.parent.parent,
          key = store.arguments[0];
        const prev = ts.isBlock(b) && b.statements[b.statements.indexOf(store.parent) - 1];
        if (
          !prev ||
          !ts.isIfStatement(prev) ||
          !call(prev.expression) ||
          !property(prev.expression.expression, 'has') ||
          !match(prev.expression.expression.expression) ||
          !ts.isReturnStatement(prev.thenStatement) ||
          prev.expression.arguments[0]?.getText() !== key.getText() ||
          !ts.isIdentifier(key)
        )
          return fail(
            meta,
            'MAP_OVERWRITE',
            site,
            'duplicate key can discard a disposer',
            'Ownership.execute 1 [.overwrite] = none',
          );
        mark(prev);
      }
      ops.push(delayed ? '[.guarded]' : '[.insert]');
    }
  }
  if (!disposed)
    return fail(
      meta,
      index < 0 ? 'MISSING_CLEANUP' : 'COLLECTION_RETAINED',
      d,
      'teardown must release and clear storage',
      'Ownership.execute 1 [] ≠ some 0',
    );
  for (const n of nodes(component.body, match)) {
    if (observed.has(n) || n === d.name) continue;
    const guard = parent(n, ts.isIfStatement);
    if (kind === 'slot' && guard && close(guard) && enclosing(guard) !== stop) {
      ops.push('[.drop]');
      continue;
    }
    const st = parent(n, ts.isExpressionStatement);
    if (kind !== 'slot' && enclosing(n) !== stop) {
      const loop = parent(n, ts.isForOfStatement);
      if (loop && drains(loop) && ts.isBlock(loop.parent)) {
        const after = loop.parent.statements[loop.parent.statements.indexOf(loop) + 1];
        if (after && clear(after)) {
          mark(loop);
          mark(after);
          ops.push('[.drain]');
          continue;
        }
      }
    }
    if (kind === 'slot' && st && enclosing(st) !== stop) {
      const b = st.parent;
      if (close(st) || (ts.isIfStatement(b) && close(b))) {
        ops.push('[.drop]');
        continue;
      }
      if (
        reset(st) &&
        ((ts.isBlock(b) && b.statements.some((x, i) => close(x) && b.statements[i + 1] === st)) ||
          (api.release === 'clearTimeout' && sites.some((s) => s.arguments[0] === enclosing(st))))
      )
        continue;
    }
    return unsupported('Untracked storage access at line ' + line(n));
  }
  const rule = kind === 'slot' ? 'slot' : 'collection',
    end = kind === 'slot' ? '[.drop]' : '[.drain]';
  const args = '[' + ops.join(', ') + '] ' + end;
  return {
    ...meta,
    ops,
    cleanup: line(stop),
    statement:
      ': Ownership.Clean ' +
      args +
      ' 0' +
      (meta.fenced ? ' ∧ Ownership.resumed false true = some 0' : '') +
      ' := by ' +
      (meta.fenced ? '\n  constructor\n  · ' : '') +
      'apply Ownership.' +
      rule +
      ' <;> decide' +
      (meta.fenced ? '\n  · decide' : ''),
  };
}

export function lifecycleProofs(ctx) {
  const handled = new Set(),
    groups = new Map();
  ctx.handled = handled;
  for (const [owner, sites] of ctx.owners) recurring(ctx, owner, sites);
  for (const [owner, sites] of ctx.owners) {
    if (handled.has(owner)) continue;
    const stores = sites.map((s) => storage(ctx, s));
    if (!stores[0] || !stores.every((x) => x?.d === stores[0].d)) continue;
    const key = stores[0].d;
    if (!groups.has(key)) groups.set(key, { ...stores[0], sites: [] });
    groups.get(key).sites.push(...sites);
    handled.add(owner);
  }
  for (const group of groups.values()) ctx.issues.push(lifecycle(ctx, group));
  return handled;
}

// Global containers can retain local data through chains of constant aliases
// and closures. Vertices are declaration positions, never identifier spellings.
function captureProof(checker, root, store, value, calls) {
  const edges = [],
    labels = { 0: 'module' },
    seen = new Set(),
    targets = [];
  const nodeId = (n) => n.getStart() + 1;
  function link(a, b, name) {
    edges.push([a, b]);
    labels[b] = name;
  }
  function trace(n, from) {
    if (!n || seen.has(n)) return;
    seen.add(n);
    if (ts.isParameterDeclaration(n) || ts.isBindingElement(n)) {
      link(from, nodeId(n), n.name.getText());
      targets.push(nodeId(n));
      return;
    }
    if (fn(n) || ts.isFunctionDeclaration(n)) {
      const v = nodeId(n);
      link(from, v, 'closure at ' + line(n));
      for (const x of nodes(n, ts.isIdentifier)) {
        if (ts.isPropertyAccessExpression(x.parent) && x.parent.name === x) continue;
        const d = ts.isShorthandPropertyAssignment(x.parent)
          ? checker.getShorthandAssignmentValueSymbol(x.parent)?.declarations?.[0]?.resolve()
          : decl(checker, x);
        if (
          !d ||
          d.getSourceFile() !== root.getSourceFile() ||
          (d.pos >= n.pos && d.end <= n.end) ||
          !enclosing(d)
        )
          continue;
        if (
          !ts.isVariableDeclaration(d) &&
          !ts.isParameterDeclaration(d) &&
          !ts.isBindingElement(d) &&
          !ts.isFunctionDeclaration(d)
        )
          continue;
        const dest = nodeId(d);
        link(v, dest, x.text);
        if (
          ts.isVariableDeclaration(d) &&
          d.initializer &&
          (fn(d.initializer) || ts.isIdentifier(d.initializer))
        )
          trace(d.initializer, dest);
        else if (ts.isFunctionDeclaration(d)) trace(d, dest);
        else targets.push(dest);
      }
    } else if (ts.isIdentifier(n)) {
      const d = decl(checker, n);
      if (d && d.getSourceFile() === root.getSourceFile()) {
        if (
          ts.isVariableDeclaration(d) &&
          enclosing(d) &&
          !fn(d.initializer) &&
          !(d.initializer && ts.isIdentifier(d.initializer))
        ) {
          link(from, nodeId(d), d.name.getText());
          targets.push(nodeId(d));
        } else trace(ts.isVariableDeclaration(d) ? d.initializer : d, from);
      }
    }
  }
  link(0, nodeId(root), root.name.text);
  trace(value, nodeId(root));
  if (edges.length === 1) return;
  const meta = { name: root.name.text, line: line(store), model: 'capture', edges, labels };
  if (edges.length > 128) return { ...meta, reason: 'Capture graph exceeds 128 edges' };
  const graph = '[' + edges.map(([a, b]) => '(' + a + ',' + b + ')').join(',') + ']';
  if (targets.length) {
    const target = targets[0];
    const setup = enclosing(store);
    if (
      assignment(store) &&
      ts.isPropertyAccessExpression(store.left) &&
      ts.isIdentifier(store.left.expression) &&
      fn(setup) &&
      call(setup.parent) &&
      calls.get(setup.parent)?.effect &&
      ts.isBlock(setup.body) &&
      setup.body.statements.length === 2 &&
      expr(setup.body.statements[0]) === store
    ) {
      const release = cleanup(setup);
      const body = release && statements(release.body);
      if (body?.length === 1 && !release.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword)) {
        const clear = expr(body[0]);
        if (
          assignment(clear) &&
          property(clear.left, store.left.name.text) &&
          same(checker, clear.left.expression, root) &&
          clear.right.kind === ts.SyntaxKind.NullKeyword
        ) {
          const after = edges.filter(([a]) => a !== nodeId(root));
          const remaining = '[' + after.map(([a, b]) => '(' + a + ',' + b + ')').join(',') + ']';
          return {
            ...meta,
            after,
            cleanup: line(clear),
            statement:
              ': ¬ Ownership.Reach ' +
              remaining +
              ' 0 ' +
              target +
              ' := by apply Ownership.separated _ [0,' +
              nodeId(root) +
              '] <;> decide',
          };
        }
      }
    }
    // Materialize each vertex to avoid leaving implicit source IDs unresolved.
    let cur = target,
      proof = [];
    while (cur !== 0) {
      const prev = edges.find((e) => e[1] === cur)[0];
      proof.push('apply Ownership.Reach.hop (a := ' + prev + ')');
      cur = prev;
    }
    return {
      ...meta,
      witness: {
        code: 'ROOT_CAPTURE',
        index: 0,
        line: line(store),
        detail: 'module root reaches ' + labels[target],
      },
      statement:
        ': Ownership.Reach ' +
        graph +
        ' 0 ' +
        target +
        ' := by\n  ' +
        proof.join('\n  ') +
        '\n  exact Ownership.Reach.start\n  all_goals decide',
    };
  }
  // No local target was extracted. Avoid claiming separation from unobserved data.
}

function cacheProof(file, checker, d, capacity) {
  const meta = { name: d.name.text, line: line(d), model: 'cache' };
  const unsupported = (reason) => ({ ...meta, reason });
  if (!/^(0|[1-9]\d{0,8})$/.test(capacity ?? ''))
    return unsupported('Expected @capacity followed by an integer');
  const cap = Number(capacity),
    init = d.initializer;
  const array = init && ts.isArrayLiteralExpression(init) && !init.elements.length;
  const kind = array
    ? 'array'
    : init && ts.isNewExpression(init) && !init.arguments?.length
      ? init.expression.getText()
      : '';
  if (d.parent.parent.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword))
    return unsupported('Exported cache can be mutated externally');
  if (!(d.parent.flags & ts.NodeFlags.Const) || !['array', 'Map', 'Set'].includes(kind))
    return unsupported('Expected an empty const Map, Set or array');
  if (!array && !decl(checker, init.expression)?.getSourceFile().isDeclarationFile)
    return unsupported('Expected a standard collection');
  const match = (n) => same(checker, n, d);
  const size = (n) => property(n, array ? 'length' : 'size') && match(n.expression);
  const writes = [];
  for (const x of nodes(file, match)) {
    if (x === d.name) continue;
    const prop = x.parent,
      c = prop.parent;
    if (size(prop) && ts.isBinaryExpression(c) && !ts.isAssignmentOperator(c.operatorToken.kind)) continue;
    if (
      !ts.isPropertyAccessExpression(prop) ||
      !call(c) ||
      c.expression !== prop ||
      c.questionDotToken ||
      prop.questionDotToken
    )
      return unsupported('Cache alias or untracked mutation at line ' + line(x));
    if (['clear', 'delete', 'has', 'get', 'pop', 'shift'].includes(prop.name.text)) continue;
    if (
      prop.name.text !== { array: 'push', Map: 'set', Set: 'add' }[kind] ||
      c.arguments.length !== (kind === 'Map' ? 2 : 1) ||
      !ts.isExpressionStatement(c.parent) ||
      !c.arguments.every((a) => ts.isIdentifier(a) || ts.isNumericLiteral(a) || ts.isStringLiteral(a))
    )
      return unsupported('Expected single direct cache insertion with stable arguments');
    const st = c.parent,
      block = st.parent;
    const cond = ts.isBlock(block) ? block.parent : block;
    const before = ts.isBlock(block) && block.statements[block.statements.indexOf(st) - 1];
    const guard = (n, op) =>
      ts.isBinaryExpression(n) &&
      size(n.left) &&
      n.operatorToken.getText() === op &&
      ts.isNumericLiteral(n.right) &&
      Number(n.right.text) === cap;
    const bounded =
      (ts.isIfStatement(cond) &&
        cond.thenStatement === (ts.isBlock(block) ? block : st) &&
        (!ts.isBlock(block) || block.statements[0] === st) &&
        guard(cond.expression, '<')) ||
      (before &&
        ts.isIfStatement(before) &&
        guard(before.expression, '>=') &&
        ts.isReturnStatement(before.thenStatement));
    writes.push({ line: line(x), bounded: !!bounded, site: c });
  }
  if (!writes.length) return unsupported('No cache insertion found');
  const bad = writes.find((w) => !w.bounded);
  const info = { ...meta, cap, writes: writes.map(({ line, bounded }) => ({ line, bounded })) };
  if (bad)
    return {
      ...info,
      witness: {
        code: 'CACHE_LIMIT',
        index: 0,
        line: line(bad.site),
        detail: 'fresh insertions may exceed ' + cap,
      },
      statement:
        ': Ownership.sizeAfter ' +
        cap +
        ' false ' +
        (cap + 1) +
        ' > ' +
        cap +
        ' := by rw [Ownership.unbounded]; decide',
    };
  return {
    ...info,
    statement: ': ∀ n, Ownership.sizeAfter ' + cap + ' true n ≤ ' + cap + ' := Ownership.bounded _ _ rfl',
  };
}

export function rootProofs(file, checker, calls) {
  const issues = [];
  for (const d of nodes(file, ts.isVariableDeclaration)) {
    const limit = tag(d.parent.parent, 'capacity');
    if (limit && ts.isVariableStatement(d.parent.parent))
      issues.push(cacheProof(file, checker, d, annotation(limit)));
  }
  for (const n of nodes(file, (x) => assignment(x) || call(x))) {
    if (!enclosing(n)) continue;
    const target = assignment(n) ? n.left : n.expression;
    if (
      !assignment(n) &&
      (!ts.isPropertyAccessExpression(target) || !['push', 'set', 'add'].includes(target.name.text))
    )
      continue;
    let base = target;
    while (ts.isPropertyAccessExpression(base)) base = base.expression;
    if (!ts.isIdentifier(base)) continue;
    const root = decl(checker, base);
    if (!root || !ts.isVariableDeclaration(root) || root.getSourceFile() !== file || enclosing(root))
      continue;
    const value = assignment(n) ? n.right : n.arguments.at(-1);
    if (!value || (!fn(value) && !ts.isIdentifier(value))) continue;
    if (ts.isIdentifier(value)) {
      const binding = decl(checker, value);
      if (
        !binding ||
        (!ts.isFunctionDeclaration(binding) &&
          !(ts.isVariableDeclaration(binding) && fn(binding.initializer)))
      )
        continue;
    }
    // Direct handle captures are already reported with the precise escape path.
    if (nodes(value, ts.isIdentifier).some((id) => calls.get(decl(checker, id)?.initializer)?.resource))
      continue;
    const report = captureProof(checker, root, n, value, calls);
    if (report) issues.push(report);
  }
  return issues;
}
