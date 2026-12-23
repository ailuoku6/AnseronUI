import * as ts from 'typescript/unstable/ast';
import { lifecycleProofs, rootProofs, transferContract } from './ownership.mjs';
import { join } from 'node:path';

const line = (n) => n.getSourceFile().getLineAndCharacterOfPosition(n.getStart()).line + 1;
const callback = (n) => n && (ts.isArrowFunction(n) || ts.isFunctionExpression(n));
const pathLimit = 128;

function classify(checker, call, ui) {
  const d = checker.getResolvedSignature(call)?.declaration?.resolve();
  const path = d?.getSourceFile().fileName;
  const name = d?.name?.getText();
  const target = call.expression;
  const spelling = ts.isPropertyAccessExpression(target) ? target.name.text : target.getText();
  if (path?.startsWith(ui)) {
    if (
      path.endsWith('/native-services.ts') &&
      name === 'get' &&
      !call.arguments.length &&
      d.type?.getText()?.startsWith('Promise<')
    )
      return { nativeRead: true };
    if (name === 'useRef') return { ref: true };
    if (['useEffect', 'usePageEffect'].includes(name)) return { effect: name };
    if (
      ['subscribe', 'watchPosition'].includes(name) ||
      (ts.isFunctionTypeNode(d) && d.parent.name?.text === 'SubscribeNative')
    )
      return { resource: name ?? 'subscribe', release: 'call' };
  }
  if (
    path?.startsWith(ui) ||
    (d?.getSourceFile().isDeclarationFile && /lib\.dom\.d\.ts|@types\/node\//.test(path))
  ) {
    if (name === 'setTimeout') return {
      resource: name, release: 'clearTimeout',
      dom: path.endsWith('/lib.dom.d.ts') && ts.isIdentifier(target) && target.text === name,
    };
    if (name === 'clearTimeout') return { clear: true };
  }
  if (d && ts.getJSDocTags(d).some((t) => t.tagName.text === 'consumes')) return transferContract(d, checker);
  const tags = d && ts.getJSDocTags(d).filter((t) => t.tagName.text === 'resource');
  if (tags?.length) {
    const method = ts.getTextOfJSDocComment(tags[0].comment)?.trim();
    if (tags.length !== 1 || (method && !/^[a-zA-Z_$][\w$]*$/.test(method)))
      return { unknown: 'Expected @resource or @resource methodName' };
    return { resource: name ?? spelling, release: method ? 'method.' + method : 'call', contract: true };
  }
  if (
    [
      'setTimeout',
      'setInterval',
      'subscribe',
      'watchPosition',
      'addEventListener',
      'addListener',
      'observe',
    ].includes(spelling)
  )
    return { unknown: 'Unmodeled resource API ' + spelling + ' (use @resource for a disposer factory)' };
  return {};
}

// Inventory acquisitions even outside hooks. A nested callback owns its own
// acquisitions. An inline cleanup is evaluated only after its setup exits.
export function memoryOwners(file, checker, sdk) {
  const ui = join(sdk, 'packages/ui/src') + '/';
  const calls = new Map(),
    owners = new Map(),
    effects = new Map(),
    issues = [];
  function visit(n, fn) {
    if (ts.isFunctionLikeDeclaration(n)) fn = n;
    if (ts.isCallExpression(n)) {
      const api = classify(checker, n, ui);
      calls.set(n, api);
      if (api.effect) {
        const setup = n.arguments[0];
        if (callback(setup)) effects.set(setup, api.effect);
        else issues.push({ line: line(n), name: api.effect, reason: 'Expected an inline Effect setup' });
      }
      if (api.resource || api.unknown) {
        if (!fn || !fn.body)
          issues.push({
            line: line(n),
            name: n.expression.getText(),
            reason: api.unknown ?? 'No function lifetime for this resource',
          });
        else {
          if (!owners.has(fn)) owners.set(fn, []);
          owners.get(fn).push(n);
        }
      }
    }
    n.forEachChild((child) => visit(child, fn));
  }
  visit(file);
  const handled = lifecycleProofs({ file, checker, calls, owners, effects, issues });
  issues.push(...rootProofs(file, checker, calls));
  for (const [fn, sites] of owners) {
    if (handled.has(fn)) continue;
    const name = effects.get(fn) ?? fn.name?.getText() ?? 'callback';
    const meta = {
      line: line(fn),
      name,
      resources: sites.map((site, i) => {
        const { resource, release, contract } = calls.get(site);
        return { id: i + 1, line: line(site), api: resource ?? site.expression.getText(), release, contract };
      }),
    };
    try {
      const paths = traceOwner(fn, sites, effects.has(fn), checker, calls);
      const traces = paths.map((p) => '[' + p.events.map((e) => '.' + e.op + ' ' + e.id).join(', ') + ']');
      const source = paths.map((p) => '[' + p.events.map((e) => e.source).join(', ') + ']');
      const witness = memoryFailure(paths);
      // ts2lean models successful DOM acquisitions. With a single timer
      // there is no previous handle to leak on an acquisition exception.
      const domTimer = sites.length === 1 && calls.get(sites[0]).dom &&
        ts.isFunctionDeclaration(fn) && fn.parent === file && fn.name &&
        !fn.modifiers?.some(m => m.kind === ts.SyntaxKind.AsyncKeyword) &&
        !ts.getJSDocTags(fn).length && sites[0].arguments.length === 2 &&
        callback(sites[0].arguments[0]) && !sites[0].arguments[0].parameters.length &&
        ts.isNumericLiteral(sites[0].arguments[1]);
      const moves = paths.flatMap((p) => p.events.filter((e) => e.transfer));
      const moveProofs = moves.map((e) => {
        if (e.factory)
          return (
            'Ownership.ownerAfter (some 0) [.move 0 ' + e.transfer + '] = some (some ' + e.transfer + ')'
          );
        const prefix = e.service ? '.move 0 ' + e.service + ', .move ' + e.service : '.move 0';
        return (
          'Ownership.handoff (some 0) [' + prefix + ' ' + e.transfer + ', .close ' + e.transfer + '] = true'
        );
      });
      const obligations = [
        'Ownership.Matches [' + source.join(', ') + '] [' + traces.join(', ') + ']',
        ...moveProofs,
      ];
      const proof = ['(Ownership.translation _ _ (by rfl))', ...moves.map(() => '(by decide)')];
      const property = witness ? 'Resources.Violates' : 'Resources.Safe';
      const rule = witness ? 'reject' : 'certify';
      issues.push({
        ...meta,
        domTimer: !!domTimer,
        paths,
        witness,
        model: moves.length ? 'transfer' : 'lexical',
        statement:
          ': ' +
          obligations.join(' ∧ ') +
          ' ∧ ' +
          property +
          ' [' +
          traces.join(', ') +
          '] ' +
          (witness ? witness.index + ' ' : '') +
          ':= ⟨' +
          proof.join(', ') +
          ', by apply Resources.' +
          rule +
          ' <;> decide⟩',
      });
    } catch (e) {
      if (!(e instanceof Unsupported)) throw e;
      issues.push({ ...meta, reason: e.message, at: e.at });
    }
  }
  return issues;
}

class Unsupported extends Error {
  constructor(node, message) {
    super(message);
    this.at = line(node);
  }
}

function traceOwner(fn, sites, effect, checker, calls) {
  const fail = (n, msg) => {
    throw new Unsupported(n, msg ?? 'Unsupported resource flow at ' + ts.SyntaxKind[n.kind]);
  };
  const validate = (n) => {
    if (
      n.asteriskToken ||
      ((n !== fn || effect) && n.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword)) ||
      n.parameters.some((p) => p.initializer || !ts.isIdentifier(p.name))
    )
      fail(n, 'Async Effect, generator or complex parameter lifetime');
  };
  validate(fn);
  for (const site of sites) if (calls.get(site).unknown) fail(site, calls.get(site).unknown);
  const key = (n) => {
    const d = checker.getSymbolAtLocation(n)?.declarations?.[0]?.resolve();
    return d?.getSourceFile().fileName === fn.getSourceFile().fileName ? d.pos : undefined;
  };
  const ref = (p, n) => {
    if (!n) return;
    if (ts.isIdentifier(n)) return p.bindings.get(key(n));
    if (ts.isPropertyAccessExpression(n) && ts.isIdentifier(n.expression)) {
      const service = p.services.get(key(n.expression));
      if (service?.field === n.name.text) return service.id;
    }
  };
  // Repeated tests of a const binding have the same truth value, even in cleanup.
  // Do not narrow mutable parameters, refs or property reads.
  const condition = (p, n, truth) => {
    if (ts.isParenthesizedExpression(n)) return condition(p, n.expression, truth);
    if (ts.isPrefixUnaryExpression(n) && n.operator === ts.SyntaxKind.ExclamationToken)
      return condition(p, n.operand, !truth);
    if ([ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword].includes(n.kind))
      return (n.kind === ts.SyntaxKind.TrueKeyword) === truth ? p : undefined;
    if (!ts.isIdentifier(n)) return p;
    const d = checker.getSymbolAtLocation(n)?.declarations?.[0]?.resolve();
    if (
      !d ||
      !ts.isVariableDeclaration(d) ||
      !(d.parent.flags & ts.NodeFlags.Const) ||
      d.getSourceFile().fileName !== fn.getSourceFile().fileName
    )
      return p;
    if (p.facts.has(d.pos)) return p.facts.get(d.pos) === truth ? p : undefined;
    return { ...p, facts: new Map(p.facts).set(d.pos, truth) };
  };
  const seen = new Set();
  const flags = new Set();
  // Inspect forward captures as well as resource aliases already in scope.
  const locals = new Set();
  function findLocals(n) {
    if (ts.isFunctionLikeDeclaration(n)) return;
    if (
      ts.isVariableDeclaration(n) &&
      n.initializer &&
      ![ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword].includes(n.initializer.kind)
    )
      locals.add(n.pos);
    n.forEachChild(findLocals);
  }
  findLocals(fn.body);
  const stable = (n) =>
    ts.isIdentifier(n) || (ts.isPropertyAccessExpression(n) && !n.questionDotToken && stable(n.expression));
  // The source projection uses declaration offsets, independently of handle IDs.
  // Temporary expressions get a disjoint slot when an acquisition is returned directly.
  const slot = (n) =>
    ts.isIdentifier(n)
      ? (key(n) ?? -1) + 1
      : ts.isPropertyAccessExpression(n) && ts.isIdentifier(n.expression)
        ? (key(n.expression) ?? -1) + 1
        : n.pos + fileSize;
  const fileSize = fn.getSourceFile().text.length + 2;
  const event = (p, op, id, n, operand = n, transfer, factory = false) => {
    let x = n;
    while (ts.isParenthesizedExpression(x.parent)) x = x.parent;
    const decl = ts.isVariableDeclaration(x.parent) ? x.parent : undefined;
    let source;
    if (op === 'acquire') source = '.bind ' + (decl ? decl.pos + 1 : slot(n)) + ' ' + id;
    else if (op === 'use' && decl) source = '.alias ' + (decl.pos + 1) + ' ' + slot(operand);
    else source = '.' + { use: 'read', release: 'dispose', escape: 'exportRef' }[op] + ' ' + slot(operand);
    const service = ts.isPropertyAccessExpression(operand) && ref(p, operand) ? slot(operand) : undefined;
    return {
      ...p,
      events: [
        ...p.events,
        { op, id, line: line(n), source, transfer, service, factory: factory || undefined },
      ],
    };
  };
  const branch = (p, n, reason) => ({ ...p, via: [...p.via, { line: line(n), reason }] });
  let budget = 12000;
  function limit(paths) {
    budget -= paths.length;
    if (paths.length > pathLimit || budget < 0) fail(fn, 'Resource analysis path or work limit exceeded');
    return paths;
  }
  function captures(p, n, forward = false) {
    const ids = new Set();
    function walk(x) {
      if (ts.isShorthandPropertyAssignment(x)) fail(x, 'Shorthand capture needs an explicit property value');
      if (ts.isIdentifier(x) && p.services.has(key(x))) fail(x, 'Owned service record may not escape');
      const id = ref(p, x);
      if (id) ids.add(id);
      else if (forward && ts.isIdentifier(x) && locals.has(key(x)))
        fail(x, 'Callback references a resource binding');
      x.forEachChild(walk);
    }
    walk(n);
    return [...ids];
  }
  function escape(p, id, n) {
    let operand;
    function walk(x) {
      if (ref(p, x) === id) operand = x;
      else x.forEachChild(walk);
    }
    walk(n);
    return event(p, 'escape', id, n, operand ?? n);
  }
  function simple(p, n) {
    if (ts.isIdentifier(n)) {
      if (p.services.has(key(n))) fail(n, 'Owned service record may not escape');
      const id = ref(p, n);
      return id ? event(p, 'use', id, n) : p;
    }
    if (
      ts.isStringLiteral(n) ||
      ts.isNumericLiteral(n) ||
      [ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword, ts.SyntaxKind.NullKeyword].includes(n.kind)
    )
      return p;
    if (ts.isParenthesizedExpression(n)) return simple(p, n.expression);
    if (ts.isPrefixUnaryExpression(n) && n.operator === ts.SyntaxKind.ExclamationToken)
      return simple(p, n.operand);
    if (ts.isBinaryExpression(n) && ['===', '!=='].includes(n.operatorToken.getText()))
      return simple(simple(p, n.left), n.right);
    if (callback(n) && !captures(p, n, true).length) return p;
    fail(n);
  }
  // Evaluate a direct expression, retaining the handle separately from control flow.
  function evaluate(p, n) {
    if (ts.isParenthesizedExpression(n)) return evaluate(p, n.expression);
    if (ts.isAwaitExpression(n)) {
      const arg = n.expression;
      const input =
        ts.isIdentifier(arg) &&
        fn.parameters.some((a) => a.pos === key(arg) && a.type?.getText().startsWith('Promise<'));
      if (input) return [branch(p, n, 'fulfilled'), { ...branch(p, n, 'rejected'), exit: 'throw' }];
      if (
        ts.isCallExpression(arg) &&
        !arg.arguments.length &&
        arg.expression.getText() === 'Promise.resolve' &&
        checker.getResolvedSignature(arg)?.declaration?.resolve()?.getSourceFile().isDeclarationFile
      )
        return [branch(p, n, 'fulfilled')];
      fail(n, 'Expected a settled Promise parameter or Promise.resolve()');
    }
    if (!ts.isCallExpression(n)) return [{ ...simple(p, n), value: ref(p, n) }];
    const api = calls.get(n),
      target = n.expression,
      args = n.arguments;
    if (n.questionDotToken || target.questionDotToken) fail(n, 'Optional release or acquisition');
    if (
      ts.isPropertyAccessExpression(target) &&
      target.name.text === 'then' &&
      ts.isCallExpression(target.expression) &&
      calls.get(target.expression)?.nativeRead &&
      stable(target.expression.expression) &&
      args.every(callback) &&
      !captures(p, n, true).length
    ) {
      return [p];
    }
    if (!stable(target)) fail(n, 'Dynamic call target');
    if (api.resource) {
      const id = sites.indexOf(n) + 1;
      if (!id) fail(n, 'Acquisition in cleanup requires a separate lifetime');
      seen.add(n);
      for (const arg of args) {
        if (captures(p, arg).length) fail(arg, 'Resource passed to another acquisition');
        p = simple(p, arg);
      }
      // Failure is atomic. Previously acquired handles still require cleanup.
      return [
        { ...branch(p, n, 'acquisition threw'), exit: 'throw' },
        { ...event(p, 'acquire', id, n), value: id },
      ];
    }
    if (
      api.consume &&
      args.length === 1 &&
      (ts.isIdentifier(args[0]) || ts.isPropertyAccessExpression(args[0]))
    ) {
      const owned = ref(p, args[0]);
      if (!owned || calls.get(sites[owned - 1]).release !== api.consume)
        fail(n, 'Consumer and handle release contracts disagree');
      return [event(p, 'release', owned, n, args[0], n.getStart() + 1)];
    }
    let id, release;
    if (api.clear && args.length === 1) {
      id = ref(p, args[0]);
      release = 'clearTimeout';
    } else if (!args.length && ts.isIdentifier(target)) {
      id = ref(p, target);
      release = 'call';
    } else if (!args.length && ts.isPropertyAccessExpression(target)) {
      id = ref(p, target.expression);
      release = 'method.' + target.name.text;
    }
    if (id && calls.get(sites[id - 1]).release === release)
      return [
        event(
          p,
          'release',
          id,
          n,
          api.clear ? args[0] : ts.isIdentifier(target) ? target : target.expression,
        ),
      ];
    if (api.clear && args.length === 1 && ts.isIdentifier(args[0]))
      return [event(p, 'release', 0, n, args[0])];
    if (ts.isPropertyAccessExpression(target) && ['push', 'add', 'set'].includes(target.name.text)) {
      const ids = captures(p, n);
      if (ids.length) return [ids.reduce((q, i) => escape(q, i, n), p)];
    }
    fail(n, 'Unknown call or unmatched release ' + target.getText());
  }
  function expression(p, n, returning, setup) {
    if (returning && setup && callback(n)) {
      validate(n);
      return [{ ...p, exit: 'return', cleanup: n }];
    }
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      if (
        ts.isIdentifier(n.left) &&
        flags.has(key(n.left)) &&
        [ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword].includes(n.right.kind)
      )
        return [returning ? { ...p, exit: 'return' } : p];
      const ids = captures(p, n.right);
      if (ids.length) return [ids.reduce((q, i) => escape(q, i, n), p)];
      fail(n);
    }
    return evaluate(p, n).map(({ value, ...q }) => {
      if (q.exit || !returning) return q;
      let operand = n;
      while (ts.isParenthesizedExpression(operand)) operand = operand.expression;
      const factory = ts.getJSDocTags(fn).find((t) => t.tagName.text === 'resource');
      if (value && factory) {
        const method = ts.getTextOfJSDocComment(factory.comment)?.trim();
        if (calls.get(sites[value - 1]).release !== (method ? 'method.' + method : 'call'))
          fail(n, 'Factory release contract mismatch');
        return { ...q, exit: 'return', cleanup: { handle: value, operand, factory: true } };
      }
      if (value && setup && calls.get(sites[value - 1]).release === 'call')
        return { ...q, exit: 'return', cleanup: { handle: value, operand } };
      if (value) q = event(q, 'escape', value, n, operand);
      return { ...q, exit: 'return' };
    });
  }
  function block(p, n, setup) {
    if (p.exit) return [p];
    if (ts.isBlock(n)) {
      let paths = [p];
      for (const st of n.statements) paths = limit(paths.flatMap((q) => block(q, st, setup)));
      return paths;
    }
    if (ts.isIfStatement(n)) {
      p = simple(p, n.expression);
      const yes = condition(branch(p, n, 'then'), n.expression, true);
      const no = condition(branch(p, n, 'else'), n.expression, false);
      return limit([
        ...(yes ? block(yes, n.thenStatement, setup) : []),
        ...(!no ? [] : n.elseStatement ? block(no, n.elseStatement, setup) : [no]),
      ]);
    }
    if (ts.isTryStatement(n)) {
      if (n.catchClause?.variableDeclaration) fail(n.catchClause, 'Catch binding is unsupported');
      let paths = block(p, n.tryBlock, setup);
      if (n.catchClause)
        paths = limit(
          paths.flatMap((q) =>
            q.exit === 'throw' ? block({ ...q, exit: undefined }, n.catchClause.block, setup) : [q],
          ),
        );
      if (!n.finallyBlock) return paths;
      return limit(
        paths.flatMap(({ exit, cleanup, ...q }) =>
          block(q, n.finallyBlock, setup).map((r) => (r.exit ? r : { ...r, exit, cleanup })),
        ),
      );
    }
    if (ts.isReturnStatement(n))
      return n.expression ? expression(p, n.expression, true, setup) : [{ ...p, exit: 'return' }];
    if (ts.isThrowStatement(n)) {
      const x = n.expression;
      if (ts.isNewExpression(x) && x.expression.getText() === 'Error') {
        for (const a of x.arguments ?? []) p = simple(p, a);
      } else {
        const ids = captures(p, x);
        if (ids.length) p = ids.reduce((q, i) => escape(q, i, x), p);
        else p = simple(p, x);
      }
      return [{ ...branch(p, n, 'throw'), exit: 'throw' }];
    }
    if (ts.isExpressionStatement(n)) return expression(p, n.expression, false, setup);
    if (ts.isVariableStatement(n) && n.declarationList.flags & ts.NodeFlags.Let) {
      for (const d of n.declarationList.declarations) {
        if (
          !ts.isIdentifier(d.name) ||
          ![ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword].includes(d.initializer?.kind)
        )
          fail(d, 'Only boolean flags may be mutable in a resource owner');
        flags.add(d.pos);
      }
      return [p];
    }
    if (ts.isVariableStatement(n) && n.declarationList.flags & ts.NodeFlags.Const) {
      let paths = [p];
      for (const d of n.declarationList.declarations) {
        if (!ts.isIdentifier(d.name) || !d.initializer) fail(d);
        const binding = key(d.name);
        if (binding === undefined) fail(d);
        // A service record may own a single immutable resource field. Only
        // the matching property may be passed to a consuming function.
        if (ts.isObjectLiteralExpression(d.initializer)) {
          const properties = d.initializer.properties;
          const prop = properties[0];
          if (
            properties.length !== 1 ||
            !ts.isPropertyAssignment(prop) ||
            !ts.isIdentifier(prop.name) ||
            !ts.isCallExpression(prop.initializer) ||
            !calls.get(prop.initializer)?.resource
          )
            fail(d, 'Expected a single owned service field');
          paths = limit(
            paths.flatMap((q) =>
              q.exit
                ? [q]
                : evaluate(q, prop.initializer).map(({ value, ...r }) => {
                    if (!value) return r;
                    const last = r.events.at(-1);
                    return {
                      ...r,
                      events: [
                        ...r.events.slice(0, -1),
                        { ...last, source: '.bind ' + (binding + 1) + ' ' + value },
                      ],
                      services: new Map(r.services).set(binding, { field: prop.name.text, id: value }),
                    };
                  }),
            ),
          );
          continue;
        }
        paths = limit(
          paths.flatMap((q) =>
            q.exit
              ? [q]
              : evaluate(q, d.initializer).map(({ value, ...r }) =>
                  value ? { ...r, bindings: new Map(r.bindings).set(binding, value) } : r,
                ),
          ),
        );
      }
      return paths;
    }
    fail(n);
  }
  function body(p, n, setup) {
    return ts.isBlock(n) ? block(p, n, setup) : expression(p, n, true, setup);
  }
  const paths = limit(
    body(
      { bindings: new Map(), services: new Map(), facts: new Map(), events: [], via: [] },
      fn.body,
      effect,
    ).flatMap(({ exit, cleanup, ...q }) => {
      if (!cleanup) return [{ ...q, exit }];
      if (cleanup.handle)
        return [
          event(
            q,
            'release',
            cleanup.handle,
            cleanup.operand,
            cleanup.operand,
            cleanup.factory ? cleanup.operand.getStart() + 1 : undefined,
            cleanup.factory,
          ),
        ];
      return body(q, cleanup.body, false);
    }),
  );
  if (seen.size !== sites.length) fail(fn, 'Acquisition outside modeled statements');
  return paths.map(({ events, via, exit }) => ({ events, via, exit: exit ?? 'end' }));
}

// Explain a rejected certificate at the originating source location. Only Lean
// can authorize success, even if this diagnostic replay finds no problem.
function memoryFailure(paths) {
  for (const [index, { events }] of paths.entries()) {
    const live = new Map();
    for (const e of events) {
      if (e.op === 'acquire') live.set(e.id, e);
      else if (e.op === 'escape') return { ...e, index, code: 'RESOURCE_ESCAPE' };
      else if (!live.has(e.id))
        return {
          ...e,
          index,
          code: !e.id ? 'WRONG_HANDLE' : e.op === 'use' ? 'USE_AFTER_RELEASE' : 'DOUBLE_RELEASE',
        };
      else if (e.op === 'release') live.delete(e.id);
    }
    if (live.size) return { ...live.values().next().value, index, code: 'RESOURCE_LEAK' };
  }
}
