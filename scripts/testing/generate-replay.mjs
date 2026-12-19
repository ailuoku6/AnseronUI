import { relative } from 'node:path';
import * as ts from 'typescript/unstable/ast';
import { parseSource, syntaxChildren } from '../agent/syntax.mjs';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

const read = (path) => readFileSync(path, 'utf8');
const print = (n) => n.getText().replace(/\s+/g, ' ');
function find(root, match) {
  const hits = [];
  function walk(n) {
    if (match(n)) hits.push(n);
    n.forEachChild(walk);
  }
  walk(root);
  return hits;
}
function only(hits, label) {
  assert.equal(hits.length, 1, 'Expected one ' + label);
  return hits[0];
}
function fail(node, message) {
  const f = node.getSourceFile();
  throw Error(
    f.fileName +
      ':' +
      (1 + f.getLineAndCharacterOfPosition(node.getStart()).line) +
      ' ' +
      message +
      ' ' +
      print(node),
  );
}
// The variables are a typed projection of validated records. Expressions are
// pure, so JS short circuit and Bool evaluation have the same observable value.
function translate(n, scope) {
  if (ts.isParenthesizedExpression(n)) return translate(n.expression, scope);
  const key = print(n);
  if (scope.has(key)) return scope.get(key);
  if (ts.isNumericLiteral(n) && /^\d+$/.test(n.text) && Number.isSafeInteger(+n.text)) return [n.text, 'Nat'];
  if (ts.isPrefixUnaryExpression(n) && n.operator === ts.SyntaxKind.ExclamationToken) {
    const [x, t] = translate(n.operand, scope);
    if (t === 'Bool') return ['(!' + x + ')', 'Bool'];
  }
  if (ts.isBinaryExpression(n)) {
    const [l, lt] = translate(n.left, scope),
      [r, rt] = translate(n.right, scope);
    if (lt !== rt) fail(n, 'Mixed types');
    const op = n.operatorToken.getText();
    if (op === '===' || op === '!==') return ['(' + l + (op === '===' ? ' == ' : ' != ') + r + ')', 'Bool'];
    if (lt === 'Bool' && ['&&', '||'].includes(op)) return ['(' + l + ' ' + op + ' ' + r + ')', 'Bool'];
    if (lt === 'Nat' && ['>=', '<=', '>', '<'].includes(op))
      return ['(decide (' + l + ' ' + op + ' ' + r + '))', 'Bool'];
    if (lt === 'Nat' && op === '+') return ['(' + l + ' + ' + r + ')', 'Nat'];
  }
  fail(n, 'Unsupported expression');
}
// Decode the source tree separately from the fast Bool emitter. A missing
// nullable receiver is a failed read, even if a later operand masks the value.
const operators = new Map([
  [ts.SyntaxKind.BarBarToken, 'orElse'],
  [ts.SyntaxKind.AmpersandAmpersandToken, 'andThen'],
  [ts.SyntaxKind.EqualsEqualsEqualsToken, 'strictEq'],
  [ts.SyntaxKind.ExclamationEqualsEqualsToken, 'strictNe'],
  [ts.SyntaxKind.LessThanEqualsToken, 'le'],
  [ts.SyntaxKind.GreaterThanEqualsToken, 'ge'],
  [ts.SyntaxKind.LessThanToken, 'lt'],
  [ts.SyntaxKind.GreaterThanToken, 'gt'],
  [ts.SyntaxKind.PlusToken, 'add'],
]);
const nullable = {
  canReuse: { old: 'mounted', props: 'mounted', contexts: 'mounted' },
  skipRegion: { removed: 'present' },
  detach: { before: 'old', after: 'fresh' },
  removeRoot: { parent: 'old' },
  rejectPacket: { current: 'alive' },
  rejectChunk: { tx: 'started', count: 'started' },
  incomplete: { tx: 'started', expected: 'started', total: 'started' },
  ignoreAck: { ready: 'pending', busy: 'pending', revision: 'pending' },
  ignoreCore: { generation: 'alive', revision: 'pending' },
  ignoreResult: { active: 'pending', measure: 'pending' },
  badHookCount: { length: 'mounted' },
  ...Object.fromEntries(
    ['state', 'reducer', 'ref', 'effect', 'memo', 'services'].map((k) => [
      k + 'Mismatch',
      { kind: 'mounted' },
    ]),
  ),
  invalidDeps: { leftSize: '(a != missing)', rightSize: '(b != missing)' },
  advance: { block: '(decide (next <= count))' },
};
// Require a syntactic guard on every nullable receiver even before asking
// Lean to prove the more general evaluation property.
function guardedReads(n, scope, reads, known = new Set()) {
  const id = scope.get(print(n))?.[0];
  if (id) {
    if (Object.hasOwn(reads, id) && !known.has(reads[id])) fail(n, 'Unguarded read');
    return;
  }
  if (ts.isBinaryExpression(n)) {
    guardedReads(n.left, scope, reads, known);
    const next = new Set(known);
    const op = n.operatorToken.getText();
    function facts(x) {
      if (ts.isParenthesizedExpression(x)) return facts(x.expression);
      if (ts.isBinaryExpression(x) && x.operatorToken.getText() === op) {
        facts(x.left);
        facts(x.right);
      } else if (op === '&&') next.add(translate(x, scope)[0]);
      else if (op === '||') {
        if (ts.isPrefixUnaryExpression(x) && x.operator === ts.SyntaxKind.ExclamationToken)
          next.add(translate(x.operand, scope)[0]);
        if (ts.isBinaryExpression(x) && x.operatorToken.getText() === '===')
          next.add('(' + translate(x.left, scope)[0] + ' != ' + translate(x.right, scope)[0] + ')');
      }
    }
    if (op === '&&' || op === '||') facts(n.left);
    guardedReads(n.right, scope, reads, next);
  } else n.forEachChild((c) => guardedReads(c, scope, reads, known));
}

function decode(n, scope, reads) {
  if (scope.has(print(n))) {
    const [id] = scope.get(print(n));
    return Object.hasOwn(reads, id) ? '(.field ' + reads[id] + ' ' + id + ')' : '(.value ' + id + ')';
  }
  if (ts.isParenthesizedExpression(n)) return decode(n.expression, scope, reads);
  if (ts.isNumericLiteral(n)) return '(.value ' + n.text + ')';
  if (ts.isPrefixUnaryExpression(n) && n.operator === ts.SyntaxKind.ExclamationToken)
    return '(.neg ' + decode(n.operand, scope, reads) + ')';
  if (
    ts.isBinaryExpression(n) &&
    n.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken &&
    scope.get(print(ts.isParenthesizedExpression(n.left) ? n.left.expression : n.left))?.[1] === 'Bool'
  )
    return '(.boolNe ' + decode(n.left, scope, reads) + ' ' + decode(n.right, scope, reads) + ')';
  if (ts.isBinaryExpression(n) && operators.has(n.operatorToken.kind))
    return (
      '(.' +
      operators.get(n.operatorToken.kind) +
      ' ' +
      decode(n.left, scope, reads) +
      ' ' +
      decode(n.right, scope, reads) +
      ')'
    );
  fail(n, 'Unsupported source operation');
}

export function generate(load = read) {
  const lines = [
    '-- Generated by npm run formal:generate. Reviewed projections only.',
    'import Expression',
    'set_option autoImplicit false',
    'namespace Replay',
    '',
  ];
  const contexts = {},
    holes = new Map(),
    owners = new Map();
  function source(file, cls) {
    const path = 'packages/' + file + '.ts';
    const { file: unit, diagnostics } = parseSource(path, load(path));
    assert.equal(diagnostics.length, 0, path);
    const members = cls
      ? only(
          unit.statements.filter((n) => ts.isClassDeclaration(n) && n.name?.text === cls),
          cls,
        ).members
      : unit.statements;
    return (name) => {
      const owner = only(
        members.filter(
          (n) => (ts.isMethodDeclaration(n) || ts.isFunctionDeclaration(n)) && n.name?.text === name,
        ),
        name,
      );
      owners.set((cls ?? file) + '.' + name, owner);
      return owner.body;
    };
  }
  const core = source('core/src/business-runtime', 'BusinessRuntime'),
    proto = source('protocol/src/index', 'CommitAssembler'),
    props = source('protocol/src/index'),
    list = source('ui/src/virtual-layout', 'VariableHeightLayout');
  function rule(name, n, fields) {
    const scope = new Map(),
      params = [];
    for (const [id, expr] of Object.entries(fields)) {
      const t = id.startsWith('n_') ? 'Nat' : 'Bool',
        arg = id.replace(/^n_/, '');
      scope.set(expr, [arg, t]);
      params.push('(' + arg + ' : ' + t + ')');
    }
    const [term, type] = translate(n, scope);
    assert.equal(type, 'Bool', name);
    holes.set(n, name);
    lines.push(
      '-- ' + relative(process.cwd(), n.getSourceFile().fileName).replaceAll('\\\\', '/') + ' / ' + print(n).replace(/\s+/g, ' '),
      'def ' + name + ' ' + params.join(' ') + ' : Bool :=',
      '  ' + term,
      '',
    );
    const reads = nullable[name] ?? {};
    guardedReads(n, scope, reads);
    const args = [...scope.values()].map(([id]) => id).join(' ');
    const cases = [...new Set(Object.values(reads))].map((id) =>
      id.startsWith('(')
        ? name === 'advance'
          ? 'by_cases within : next ≤ count'
          : 'by_cases h' + id[1] + ' : ' + id[1] + ' = missing'
        : 'cases ' + id,
    );
    // Split wide short-circuit conditions before reducing Option.bind.
    if (name === 'renderNow')
      cases.push(
        'cases backlog',
        'cases visible',
        'cases dirty',
        'cases pending',
        'cases recovering',
        'cases core',
        'cases host',
      );
    if (name === 'canReuse') cases.push('cases props', 'cases contexts', 'cases pending');
    if (name === 'skipDispatch') cases.push('cases active');
    lines.push(
      'theorem ' + name + 'Exact ' + params.join(' ') + ' :',
      '    TS.eval ' + decode(n, scope, reads) + ' =',
      '    some (' + name + ' ' + args + ') := by',
      '  ' +
        [
          ...cases,
          'simp [TS.eval, ' +
            ([...scope.values()].some(([, t]) => t === 'Nat') ? 'TS.number, ' : '') +
            name +
            (name === 'advance' ? ', within' : name === 'invalidDeps' ? ', ha, hb' : '') +
            ']',
        ].join(' <;> '),
      '  all_goals grind',
      '',
    );
  }
  const guard = (body, match) =>
    only(
      find(body, (n) => ts.isIfStatement(n) && match(n)),
      body.parent.name?.text + ' guard',
    ).expression;
  const throws = (body, code) =>
    guard(
      body,
      (n) => ts.isThrowStatement(n.thenStatement) && n.thenStatement.expression.arguments?.[0]?.text === code,
    );
  const first = (b) => {
    assert(ts.isIfStatement(b.statements[0]));
    return b.statements[0].expression;
  };
  const handle = core('handle'),
    accept = proto('accept'),
    receive = core('acceptCoreResult');
  const branch = (body, kind) =>
    only(
      find(
        body,
        (n) =>
          ts.isIfStatement(n) &&
          ts.isBinaryExpression(n.expression) &&
          n.expression.right.text === kind &&
          n.expression.operatorToken.getText() === '===',
      ),
      kind,
    ).thenStatement;
  const returns = (n) => ts.isReturnStatement(n.thenStatement);
  rule(
    'rejectCreate',
    guard(
      branch(handle, 'CreateSurface'),
      (n) => returns(n) && ts.isBlock(n.parent) && n.parent.parent === branch(handle, 'CreateSurface').parent,
    ),
    {
      n_incoming: 'input.surfaceGeneration',
      n_previous: 'previous',
      existsNow: 'this.surfaces.has(input.surfaceId)',
    },
  );
  rule(
    'rejectPacket',
    guard(handle, (n) => n.parent === handle && returns(n)),
    { alive: 'surface', n_current: 'surface.generation', n_incoming: 'input.surfaceGeneration' },
  );
  rule('rejectChunk', throws(accept, 'INVALID_COMMIT_CHUNK'), {
    started: 'this.begin',
    n_tx: 'this.begin.transactionId',
    n_incoming: 'payload.transactionId',
    n_index: 'payload.index',
    n_count: 'this.begin.chunkCount',
    valid: 'validPayload(payload)',
  });
  rule('conflict', throws(accept, 'CONFLICTING_COMMIT_CHUNK'), {
    n_stored: 'JSON.stringify(previous)',
    n_wire: 'payload.data',
  });
  rule('incomplete', throws(accept, 'INCOMPLETE_COMMIT'), {
    started: 'begin',
    n_tx: 'begin.transactionId',
    n_incoming: 'payload.transactionId',
    n_size: 'this.chunks.size',
    n_expected: 'begin.chunkCount',
    n_commands: 'this.count',
    n_total: 'begin.commandCount',
  });
  const ack = core('ack');
  rule('ignoreAck', guard(ack, returns), {
    pending: 'draft',
    ready: 'draft.readyForAck',
    busy: 'draft.finalizing',
    n_ack: 'revision',
    n_revision: 'draft.revision',
  });
  rule(
    'ignoreCore',
    guard(receive, (n) => returns(n) && ts.isPrefixUnaryExpression(leftmost(n.expression))),
    {
      alive: 'surface',
      n_generation: 'surface.generation',
      n_incoming: 'result.generation',
      pending: 'draft',
      n_revision: 'draft.revision',
      n_tx: 'result.transactionId',
    },
  );
  function leftmost(n) {
    return ts.isBinaryExpression(n) ? leftmost(n.left) : n;
  }
  rule('publish', first(branch(receive, 'Finalized')), { busy: 'draft.finalizing' });
  rule('hostAck', first(branch(handle, 'ResetAck')), {
    recovering: 'surface.recovering',
    n_incoming: 'payload.resetToken',
    n_token: 'surface.resetToken',
  });
  rule(
    'coreAck',
    guard(branch(receive, 'SurfaceReset'), (n) => !returns(n)),
    {
      n_generation: 'surface?.generation',
      n_incoming: 'result.generation',
      recovering: 'surface.recovering',
      n_token: 'surface.resetToken',
      n_ack: 'result.resetToken',
    },
  );
  rule('waitReset', first(core('resumeRecovery')), {
    core: 'surface.coreResetAck',
    host: 'surface.hostResetAck',
  });
  const result = branch(handle, 'ModuleResult'),
    cleanup = core('cleanupFrame'),
    invoke = core('invokeModule');
  rule(
    'denyInvoke',
    guard(invoke, (n) => returns(n) && print(n.thenStatement).includes('SURFACE_DISPOSED')),
    {
      active: 'owner.active',
      disposed: 'this.disposed',
      n_registered: 'this.surfaces.get(surface.id)',
      n_owner: 'surface',
    },
  );
  rule(
    'ignoreResult',
    guard(result, (n) => n.parent === result && returns(n)),
    {
      pending: 'request',
      active: 'request.owner.active',
      n_measure: 'request.measureNodeId',
      n_absent: 'undefined',
    },
  );
  rule('resolveOK', result.statements.at(-1).expression, { ok: 'payload.ok' });
  rule(
    'cancelOwner',
    guard(
      cleanup,
      (n) => ts.isForOfStatement(n.parent) && n.parent.expression.getText() === 'surface.modules',
    ),
    { n_owner: 'request.owner', n_slot: 'slot' },
  );
  const deps = source('core/src/business-runtime')('sameDeps');
  rule('invalidDeps', first(deps), {
    n_a: 'a',
    n_b: 'b',
    n_missing: 'undefined',
    n_leftSize: 'a.length',
    n_rightSize: 'b.length',
  });
  rule('different', deps.statements[1].statement.expression, { same: 'Object.is(a[i], b[i])' });
  const visit = core('visitElement'),
    publish = core('publish');
  const begin = core('beginRender'),
    state = core('newStateSlot');
  const web = source('render-web/src/reference-host', 'BrowserHost');
  const timers = source('ui/src/timers');
  const select = (b, text) => guard(b, (n) => print(n.expression).includes(text));
  rule('skipDispatch', select(state, '!slot.active'), { active: 'slot.active', disposed: 'this.disposed' });
  rule('visitedOwner', select(begin, 'draft.frames.has(owner)'), {
    visited: 'draft.frames.has(owner)',
    removed: 'draft.removedFrames.has(owner)',
  });
  rule('skipRegion', select(begin, '!region'), {
    present: 'region',
    removed: 'draft.removedRegions.has(region.path)',
  });
  rule('syncInput', select(begin, 'draft.removedHosts.has(id)'), {
    existsNow: 'node',
    removed: 'draft.removedHosts.has(id)',
  });
  rule('propagate', select(begin, 'sameOutput'), { same: 'this.sameOutput(region.output, output)' });
  rule('notifyConsumers', select(visit, 'Object.is(previous.value'), {
    n_old: 'previous?.kind',
    n_provider: '"provider"',
    same: 'Object.is(previous.value, element.value)',
  });
  rule('canReuse', select(visit, 'sameProps(base.props'), {
    mounted: 'base',
    n_old: 'base.component',
    n_next: 'element.component',
    props: 'sameProps(base.props, props)',
    contexts: 'contextsUnchanged',
    pending: 'hasPendingState',
  });
  rule('renderNow', select(core('step'), 'this.incoming.length'), {
    n_backlog: 'this.incoming.length',
    visible: 'surface.visible',
    dirty: 'surface.dirty',
    pending: 'surface.pending',
    recovering: 'surface.recovering',
    core: 'surface.coreResetAck',
    host: 'surface.hostResetAck',
  });
  const provider = core('providerFor');
  rule('nearestProvider', select(provider, 'ancestor.element.contextId'), {
    n_kind: 'ancestor.element.kind',
    n_provider: '"provider"',
    n_key: 'ancestor.element.contextId',
    n_desired: 'id',
  });
  // Project Set actions onto membership of an arbitrary queried pair.
  // A missing bucket has no members. Creation and pruning preserve this view.
  for (const [name, body] of [
    ['bindConsumer', publish],
    ['unbindConsumer', core('unbindContexts')],
  ]) {
    const loop = only(
      find(body, (n) => ts.isForOfStatement(n) && print(n.expression) === 'frame.contexts.values()'),
      name,
    );
    assert.equal(print(loop.initializer), 'const read');
    const call = only(
      find(
        loop,
        (n) =>
          ts.isCallExpression(n) &&
          ts.isPropertyAccessExpression(n.expression) &&
          print(n.expression.expression) === 'consumers',
      ),
      name,
    );
    assert.equal(call.arguments.length, 1);
    assert.equal(print(call.arguments[0]), 'frame.path');
    assert.equal(print(call.parent), print(call) + ';');
    const method = call.expression.name.text;
    if (!['add', 'delete'].includes(method)) fail(call, 'Unknown consumer action');
    lines.push(
      '-- ' + print(call),
      'def ' + name + ' (present sameOwner sameProvider : Bool) : Bool :=',
      '  if sameOwner && sameProvider then ' + String(method === 'add') + ' else present',
      '',
    );
  }
  rule('retryFlush', select(web('flush'), 'hasPendingWork'), {
    disposed: 'this.disposed',
    work: 'this.runtime.hasPendingWork()',
  });
  rule('dropCompletion', first(web('completeModule')), {
    existsNow: 'this.requests.has(requestId)',
    disposed: 'this.disposed',
  });
  rule('timerOwner', select(timers('unregisterTimerScope'), 'owner === scope'), {
    n_owner: 'owner',
    n_scope: 'scope',
  });
  rule('timerInactive', first(timers('timeoutInScope')), { active: 'scope.active' });
  const scoped = timers('withTimerScope');
  const [saved, enter, attempt] = scoped.statements;
  assert(scoped.statements.length === 3 && ts.isTryStatement(attempt) && !attempt.catchClause);
  assert.equal(print(saved), 'const previous = current;');
  assert.equal(print(enter), 'current = scope;');
  assert.equal(attempt.tryBlock.statements.length, 1);
  assert.equal(print(attempt.tryBlock.statements[0]), 'return callback();');
  assert.equal(attempt.finallyBlock.statements.length, 1);
  const restore = attempt.finallyBlock.statements[0].expression;
  assert(
    ts.isBinaryExpression(restore) &&
      print(restore.left) === 'current' &&
      restore.operatorToken.getText() === '=',
  );
  const binding = new Map([
    ['previous', 'saved'],
    ['scope', 'entered'],
    ['current', 'after'],
  ]).get(print(restore.right));
  if (!binding) fail(restore, 'Unknown scope');
  lines.push(
    'def restoreScope ' +
      ['saved', 'entered', 'after'].map((x) => '(' + (binding === x ? '' : '_') + x + ' : Nat)').join(' ') +
      ' : Nat := ' +
      binding,
    '',
  );
  for (const method of [
    'propagateOutput',
    'retireRegion',
    'invokeEvent',
    'visit',
    'contextFor',
    'abandonScrollWindow',
  ])
    core(method);
  for (const method of ['drive', 'handle']) web(method);
  source('ui-compiler/src/index')('lowerTSX');
  for (const fn of ['localComponentReturn', 'hostTemplate']) source('ui-compiler/src/templates')(fn);

  for (const kind of ['state', 'reducer', 'ref', 'effect', 'memo', 'services']) {
    const site = only(
      find(
        visit,
        (n) =>
          ts.isIfStatement(n) &&
          ts.isThrowStatement(n.thenStatement) &&
          n.thenStatement.expression.arguments?.[0]?.text === 'HOOK_ORDER_CHANGED' &&
          print(n.expression).includes(JSON.stringify(kind)),
      ),
      kind,
    );
    rule(kind + 'Mismatch', site.expression, {
      mounted: 'old',
      n_kind: 'old.kind',
      n_expected: JSON.stringify(kind),
    });
  }
  rule(
    'changed',
    only(
      find(visit, (n) => ts.isPropertyAssignment(n) && n.name.getText() === 'changed'),
      'effect.changed',
    ).initializer,
    { mounted: 'old', same: 'sameDeps(slot.deps, deps)' },
  );
  const effect = { n_kind: 'hook.kind', n_effect: '"effect"', changed: 'hook.changed' };
  rule(
    'cleanup',
    guard(publish, (n) => print(n.thenStatement).includes('this.runCleanup(')),
    { ...effect, installed: 'hook.slot.cleanup' },
  );
  rule(
    'setup',
    guard(publish, (n) => print(n.thenStatement).includes('hook.setup);')),
    effect,
  );
  rule(
    'unmount',
    guard(
      cleanup,
      (n) => ts.isExpressionStatement(n.thenStatement) && print(n.thenStatement).includes('this.runCleanup('),
    ),
    { n_kind: 'slot.kind', n_effect: '"effect"', installed: 'slot.cleanup' },
  );
  rule('badHookCount', throws(visit, 'HOOK_COUNT_CHANGED'), {
    mounted: 'base',
    n_length: 'base.slots.length',
    n_cursor: 'cursor',
  });
  rule(
    'keepUpdate',
    only(
      find(publish, (n) => ts.isCallExpression(n) && print(n.expression) === 'hook.slot.pending.filter'),
      'pending.filter',
    ).arguments[0].body,
    { n_id: 'update.id', n_watermark: 'hook.watermark' },
  );
  const commands = source('core/src/transaction-kernel', 'TransactionSurface')('commands');
  function command(name) {
    return guard(
      commands,
      (n) =>
        ts.isExpressionStatement(n.thenStatement) &&
        ts.isCallExpression(n.thenStatement.expression) &&
        n.thenStatement.expression.arguments[0]?.properties?.[0].initializer?.text === name,
    );
  }
  const found = only(
    find(commands, (n) => ts.isCallExpression(n) && print(n.expression) === 'old.filter'),
    'retained children',
  );
  rule('retainChild', found.arguments[0].body, {
    n_current: 'this.nodes.get(id)?.parent',
    n_parent: 'parent',
    n_previous: 'oldNode(id)?.parent',
  });
  rule(
    'skipSplice',
    guard(commands, (n) => ts.isContinueStatement(n.thenStatement) && ts.isBinaryExpression(n.expression)),
    { n_head: 'sequence[i]', n_id: 'id' },
  );
  rule('detach', command('DetachChild'), {
    old: 'old',
    fresh: 'next',
    n_before: 'old.parent',
    n_after: 'next.parent',
  });
  rule('removeRoot', command('RemoveNode'), {
    old: 'old',
    existsNow: 'this.nodes.has(id)',
    n_parent: 'old.parent',
    parentAlive: 'this.nodes.has(old.parent)',
  });
  rule('bind', command('BindEvent'), {
    was: 'old?.host.events.includes(event) ?? false',
    enabled: 'next.host.events.includes(event)',
  });
  rule('sendPatch', command('PatchProps'), {
    sets: 'Object.keys(patch.set).length',
    unsets: 'patch.unset.length',
  });

  const patch = props('propPatch');
  rule(
    'writeProp',
    guard(
      patch,
      (n) => ts.isExpressionStatement(n.thenStatement) && ts.isBinaryExpression(n.thenStatement.expression),
    ),
    { same: 'Object.is(base[key], next[key])' },
  );
  rule(
    'deleteProp',
    guard(
      patch,
      (n) => ts.isExpressionStatement(n.thenStatement) && ts.isCallExpression(n.thenStatement.expression),
    ),
    { present: 'key in next' },
  );
  rule(
    'pair',
    guard(patch, (n) => ts.isBlock(n.thenStatement)),
    { value: '"value" in set', revision: '"inputRevision" in set' },
  );
  rule('sameOutput', core('sameOutput').statements[0].expression, {
    n_oldSize: 'a.length',
    n_newSize: 'b.length',
    aligned: 'a.every((node, i) => node.id === b[i].id)',
  });
  const at = list('at'),
    measure = list('measure'),
    range = list('range');
  rule(
    'advance',
    guard(at, (n) => ts.isForStatement(n.parent.parent)),
    {
      n_next: 'next',
      n_count: 'this.count',
      n_sum: 'sum',
      n_block: 'this.sums[next]',
      n_target: 'Math.max(0, offset)',
    },
  );
  rule('rejectMeasure', first(measure), {
    n_incoming: 'generation',
    n_current: 'this.generation',
    finite: 'Number.isFinite(height)',
    negative: 'height < 0',
  });
  rule('emptyRange', first(range), { nonempty: 'this.count', n_viewport: 'viewport' });
  // Compile early returns and branch order, including deletion before callbacks.
  const ops = new Map([
    ['surface.modules.delete(payload.requestId)', 'erase'],
    ['surface.modules.delete(requestId)', 'erase'],
    ['request.resolve(payload.value)', 'resolve'],
    ['request.reject(new Error(payload.value))', 'reject'],
    ['request.reject(new Error("SURFACE_DISPOSED"))', 'disposed'],
    ['this.emit(surface, { type: "CancelRequest", requestId })', 'cancel'],
    ['this.progress(surface)', 'progress'],
    ['draft.finalizing = true', 'busy'],
    [
      'this.sendCore({ type: "FinalizeRender", abi: CORE_ABI_VERSION, surfaceId: surface.id, generation: surface.generation, transactionId: revision })',
      'finalize',
    ],
  ]);
  lines.push(
    'inductive Action where',
    '  | erase | resolve | reject | disposed | cancel | progress | busy | finalize | cleanup | setup',
    '  deriving DecidableEq, Repr',
    '',
  );
  function block(nodes, conditions, tail = '[]') {
    if (!nodes.length) return tail;
    const [s, ...rest] = nodes;
    if (ts.isReturnStatement(s) && !s.expression) return '[]';
    const next = block(rest, conditions, tail);
    if (ts.isBlock(s)) return block(s.statements, conditions, next);
    if (ts.isIfStatement(s)) {
      const guard = conditions[holes.get(s.expression)];
      if (!guard) fail(s, 'Unexpected branch');
      return (
        '(if ' +
        guard +
        ' then ' +
        block([s.thenStatement], conditions, next) +
        ' else ' +
        (s.elseStatement ? block([s.elseStatement], conditions, next) : next) +
        ')'
      );
    }
    if (ts.isExpressionStatement(s) && ops.has(print(s.expression)))
      return '(.' + ops.get(print(s.expression)) + ' :: ' + next + ')';
    fail(s, 'Unexpected action');
  }
  const guardIndex = (b, name) =>
    b.statements.findIndex((s) => ts.isIfStatement(s) && holes.get(s.expression) === name);
  lines.push(
    'def complete (pending active : Bool) (measure : Nat) (ok : Bool) : List Action :=',
    '  ' +
      block(result.statements.slice(guardIndex(result, 'ignoreResult')), {
        ignoreResult: 'ignoreResult pending active measure 0',
        resolveOK: 'resolveOK ok',
      }),
    '',
    'def cancel (owner slot : Nat) : List Action :=',
    '  ' +
      block(
        [
          only(
            find(cleanup, (n) => ts.isIfStatement(n) && holes.get(n.expression) === 'cancelOwner'),
            'cancel',
          ),
        ],
        { cancelOwner: 'cancelOwner owner slot' },
      ),
    '',
    'def acknowledge (pending ready busy : Bool) (incoming revision : Nat) : List Action :=',
    '  ' +
      block(ack.statements.slice(guardIndex(ack, 'ignoreAck')), {
        ignoreAck: 'ignoreAck pending ready busy incoming revision',
      }),
    '',
  );
  const phases = find(
    publish,
    (n) => ts.isIfStatement(n) && ['cleanup', 'setup'].includes(holes.get(n.expression)),
  ).map((n) => holes.get(n.expression));
  lines.push(
    'def phases (kind effect : Nat) (dirty installed : Bool) : List Action :=',
    '  ' +
      phases
        .map(
          (p) =>
            '(if ' +
            p +
            ' kind effect dirty' +
            (p === 'cleanup' ? ' installed' : '') +
            ' then [.' +
            p +
            '] else [])',
        )
        .join(' ++ '),
    '',
  );
  // Exact fixed point domain. A unit is 1/2 pixel and a nonnegative
  // saturating difference corresponds to Math.max(0, a - b).
  const small = guard(
    measure,
    (n) => ts.isBinaryExpression(n.expression) && print(n.expression.left) === 'Math.abs(delta)',
  );
  rule('negligible', small, { n_distance: 'Math.abs(delta)', n_half: '0.5' });
  function arithmetic(n) {
    if (ts.isParenthesizedExpression(n)) return arithmetic(n.expression);
    if (['offset', 'viewport', 'overscan', 'index', 'sum'].includes(print(n))) return print(n);
    if (print(n) === 'this.count') return 'count';
    if (ts.isNumericLiteral(n) && ['0', '1'].includes(n.text)) return n.text;
    if (ts.isBinaryExpression(n) && ['+', '-'].includes(n.operatorToken.getText()))
      return '(' + arithmetic(n.left) + ' ' + n.operatorToken.getText() + ' ' + arithmetic(n.right) + ')';
    if (ts.isCallExpression(n)) {
      const [op, arity] =
        new Map([
          ['this.at', ['row', 1]],
          ['Math.min', ['min', 2]],
          ['Math.max', ['max', 2]],
        ]).get(print(n.expression)) ?? [];
      if (op && n.arguments.length === arity)
        return '(' + op + ' ' + n.arguments.map(arithmetic).join(' ') + ')';
    }
    fail(n, 'Unsupported layout operation');
  }
  const bounds = range.statements.at(-1).expression.properties;
  assert.deepEqual(
    bounds.map((p) => print(p.name)),
    ['start', 'end'],
  );
  lines.push(
    'def window (row : Nat → Nat) (count offset viewport overscan : Nat) : Nat × Nat :=',
    '  if emptyRange (decide (count > 0)) viewport then (0, 0) else',
    '    (' + bounds.map((p) => arithmetic(p.initializer)).join(', ') + ')',
    '',
    'def clampRow (index count : Nat) : Nat := ' + arithmetic(at.statements.at(-1).expression),
    '',
  );

  // Normalize the loop counter to the number of remaining bits.
  // A positive bit is 2^d, and floor(bit/2) consumes the low level.
  const loop = only(find(at, ts.isForStatement), 'binary lifting');
  assert.equal(print(loop.condition), 'bit > 0');
  assert.equal(print(loop.incrementor), 'bit = Math.floor(bit / 2)');
  assert(!loop.initializer);
  const [init, decision] = loop.statement.statements;
  assert.equal(loop.statement.statements.length, 2);
  assert.equal(holes.get(decision.expression), 'advance');
  const decl = init.declarationList.declarations;
  assert.equal(decl.length, 1);
  assert.equal(print(decl[0].name), 'next');
  const add = translate(
    decl[0].initializer,
    new Map([
      ['index', ['i', 'Nat']],
      ['bit', ['(2^d)', 'Nat']],
    ]),
  );
  assert.equal(add[1], 'Nat');
  const registers = new Map([
    ['index', 'i'],
    ['sum', 's'],
  ]);
  for (const st of decision.thenStatement.statements) {
    const e = st.expression;
    if (!ts.isBinaryExpression(e) || !registers.has(print(e.left))) fail(st, 'Unexpected loop assignment');
    const reg = print(e.left);
    const [v, t] = translate(
      e.right,
      new Map([
        ['next', ['j', 'Nat']],
        ['this.sums[next]', ['(tree j)', 'Nat']],
      ]),
    );
    const op = e.operatorToken.getText();
    if (t !== 'Nat' || !['=', '+='].includes(op)) fail(st, 'Unexpected register update');
    registers.set(reg, op === '=' ? v : '(' + registers.get(reg) + ' + ' + v + ')');
  }
  assert(!decision.elseStatement);
  lines.push(
    'def search (tree : Nat → Nat) (n x : Nat) : Nat → Nat → Nat → Nat',
    '  | 0, i, _ => i',
    '  | d+1, i, s =>',
    '    let j := ' + add[0],
    '    if advance j n s (tree j) x then search tree n x d ' +
      registers.get('index') +
      ' ' +
      registers.get('sum'),
    '    else search tree n x d i s',
    '',
  );

  // Review the enclosing TS control flow as well. These fingerprints are
  // drift alarms, never proof evidence. Only translated holes may vary freely.
  for (const name of ['discardDraft', 'disposeSurface', 'recoverSurface', 'layout']) core(name);

  for (const name of ['offset', 'reset']) list(name);
  props('patchProps');
  function skeleton(n) {
    // copySDK rewrites type-only UI import specifiers to relative paths.
    if (
      ts.isStringLiteral(n) &&
      ts.isLiteralTypeNode(n.parent) &&
      ts.isImportTypeNode(n.parent.parent) &&
      n.text === '../../ui/src/index.js'
    )
      return [n.kind, '"@anseronui/ui"'];
    if (holes.has(n)) return ['rule', holes.get(n)];
    const children = syntaxChildren(n);
    return [n.kind, children.length ? children.map(c => typeof c === 'string' ? c : skeleton(c)) : n.getText()];
  }
  for (const [key, n] of owners)
    contexts[key] = createHash('sha256')
      .update(JSON.stringify(skeleton(n)))
      .digest('hex');
  return { source: lines.join('\n') + 'end Replay\n', contexts };
}
export function checkReplay(write = false, load = read) {
  const r = generate(load);
  assert.deepEqual(
    r.contexts,
    JSON.parse(load('formal/contexts.json')),
    'TS control flow changed outside translated expressions. Review the projection and contexts.json.',
  );
  if (write) writeFileSync('formal/Replay.lean', r.source);
  else assert.equal(load('formal/Replay.lean'), r.source, 'Stale Replay.lean. Run npm run formal:generate.');
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) checkReplay(true);
