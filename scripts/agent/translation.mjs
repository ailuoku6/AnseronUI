import ts from 'typescript';

// Decode both sides independently. Never run the app or splice source text into Lean.
const jsx = (n) => ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n) || ts.isJsxFragment(n);
function requireShape(test, n, reason = 'unexpected lowering') {
  if (!test) {
    const file = n.getSourceFile(),
      pos = file.getLineAndCharacterOfPosition(n.getStart());
    throw Error(file.fileName + ':' + (pos.line + 1) + ':' + (pos.character + 1) + ' ' + reason);
  }
}
function fields(n) {
  requireShape(ts.isObjectLiteralExpression(n), n);
  const rows = new Map();
  for (const p of n.properties) {
    requireShape(
      ts.isPropertyAssignment(p) &&
        ts.isIdentifier(p.name) &&
        !rows.has(p.name.text) &&
        p.name.text !== '__proto__',
      p,
    );
    rows.set(p.name.text, p.initializer);
  }
  return rows;
}
function array(n) {
  requireShape(n && ts.isArrayLiteralExpression(n), n);
  return n.elements;
}
function number(n) {
  requireShape(ts.isNumericLiteral(n) && /^\d+$/.test(n.text), n);
  return +n.text;
}
function string(n) {
  requireShape(ts.isStringLiteral(n), n);
  return n.text;
}
function literal(n) {
  if (
    ts.isStringLiteral(n) ||
    ts.isNumericLiteral(n) ||
    [ts.SyntaxKind.NullKeyword, ts.SyntaxKind.FalseKeyword, ts.SyntaxKind.TrueKeyword].includes(n.kind)
  )
    return true;
  if (ts.isPrefixUnaryExpression(n))
    return (
      [ts.SyntaxKind.MinusToken, ts.SyntaxKind.PlusToken].includes(n.operator) &&
      ts.isNumericLiteral(n.operand)
    );
  if (ts.isArrayLiteralExpression(n)) return n.elements.every(literal);
  return (
    ts.isObjectLiteralExpression(n) &&
    n.properties.every(
      (p) =>
        ts.isPropertyAssignment(p) &&
        !ts.isComputedPropertyName(p.name) &&
        p.name.text !== '__proto__' &&
        literal(p.initializer),
    )
  );
}
const textValue = (t) => ['string', t];
const sequence = (items) => ['array', ...items];
const childValue = (items) => (items.length === 1 ? items[0] : sequence(items));
function element(tag, attrs, key, children, site) {
  const names = new Set();
  for (const [name] of attrs) {
    requireShape(
      name !== '__proto__' && !names.has(name) && name !== 'children',
      site,
      'ambiguous prop ' + name,
    );
    names.add(name);
  }
  return { tag, attrs, key, children, pos: site.pos };
}
function sourceElement(n, walk) {
  const opening = ts.isJsxFragment(n) ? null : ts.isJsxElement(n) ? n.openingElement : n;
  let tag = opening ? walk(opening.tagName) : ['fragment'];
  if (opening?.typeArguments) tag = ['generic', tag, opening.typeArguments.map(walk)];
  const attrs = [],
    children = [];
  let key = null;
  for (const p of opening?.attributes.properties ?? []) {
    requireShape(ts.isJsxAttribute(p) && ts.isIdentifier(p.name), p, 'unsupported attribute');
    const expr =
      p.initializer && ts.isJsxExpression(p.initializer) ? p.initializer.expression : p.initializer;
    requireShape(!p.initializer || expr, p, 'empty prop expression');
    const value = expr ? walk(expr) : ['true'];
    if (p.name.text === 'key') {
      requireShape(key === null, p, 'duplicate key');
      key = value;
    } else attrs.push([p.name.text, value, !expr || literal(expr)]);
  }
  for (const c of n.children ?? []) {
    if (ts.isJsxText(c)) {
      const t = c.getText().replace(/\s*\n\s*/g, ' ');
      if (t.trim()) children.push(textValue(t));
    } else if (ts.isJsxExpression(c)) {
      requireShape(!c.dotDotDotToken, c, 'spread children');
      if (c.expression) children.push(walk(c.expression));
    } else children.push(walk(c));
  }
  return element(tag, attrs, key, children.length ? childValue(children) : null, n);
}
function runtimeCall(n, walk, devtools) {
  const [type, props, key, label] = n.arguments;
  requireShape(
    (devtools ? n.arguments.length === 4 : [2, 3].includes(n.arguments.length)) &&
      !n.typeArguments &&
      !n.questionDotToken,
    n,
  );
  const tag = ts.isIdentifier(type) && type.text === '__anseronuiFragment' ? ['fragment'] : walk(type);
  const values = fields(props),
    attrs = [];
  let children = null;
  for (const [name, v] of values) {
    requireShape(children === null, n, 'children must follow props');
    if (name === 'children') children = walk(v);
    else attrs.push([name, walk(v), literal(v)]);
  }
  const result = element(tag, attrs, key ? walk(key) : null, children, n);
  if (devtools) result.debug = string(label);
  return result;
}
function exact(obj, n, keys) {
  requireShape([...obj.keys()].join(',') === keys, n, 'unexpected template fields');
  return Object.fromEntries(obj);
}
function decodePlan(n, plans, walk, hosts) {
  const [name, inputs] = n.arguments;
  requireShape(
    n.arguments.length === 2 &&
      ts.isIdentifier(name) &&
      plans.has(name.text) &&
      !n.questionDotToken &&
      !n.typeArguments,
    n,
    'unknown or reused template',
  );
  const plan = plans.get(name.text);
  plans.delete(name.text);
  const values = array(inputs),
    nodes = array(plan.nodes),
    slots = array(plan.fields).map((p) => exact(fields(p), p, 'node,field,input'));
  let cursor = 0,
    visited = 0;
  function build(id) {
    requireShape(id === visited++ && id < nodes.length, n, 'invalid template traversal');
    const desc = fields(nodes[id]);
    const { tag, key, props, children, text } = exact(
      desc,
      n,
      desc.has('text') ? 'tag,key,props,children,text' : 'tag,key,props,children',
    );
    requireShape(literal(key) && hosts.has(string(tag)), tag, 'unknown template tag');
    const attrs = [];
    for (const [field, v] of fields(props)) {
      requireShape(literal(v), v, 'nonliteral static prop');
      attrs.push([field, walk(v), true]);
    }
    let content = null;
    for (const s of slots.filter((s) => number(s.node) === id)) {
      requireShape(
        number(s.input) === cursor && cursor < values.length && content === null,
        n,
        'invalid slot order',
      );
      const field = string(s.field),
        value = walk(values[cursor++]);
      if (field === 'children') content = value;
      else attrs.push([field, value, false]);
    }
    const indices = array(children);
    requireShape(
      [!!text, !!indices.length, content !== null].filter(Boolean).length <= 1,
      n,
      'ambiguous children',
    );
    if (indices.length) content = childValue(indices.map((index) => build(number(index))));
    if (text) content = textValue(string(text));
    // A structural slot always uses an array, including singleton children.
    if (content?.[0] === 'array' && content.length === 2 && string(tag) !== 'Text') content = content[1];
    return element(
      ['id', string(tag)],
      attrs,
      key.kind === ts.SyntaxKind.NullKeyword ? null : walk(key),
      content,
      n,
    );
  }
  const result = build(0);
  requireShape(
    visited === nodes.length && cursor === values.length && cursor === slots.length,
    n,
    'unused template data',
  );
  return result;
}
const hosts = new Set(['View', 'Text', 'TextInput', 'RichText', 'ScrollView']);
function hostName(tag, checker) {
  if (!tag || !checker) return;
  let sym = checker.getSymbolAtLocation(tag);
  if (sym?.flags & ts.SymbolFlags.Alias) sym = checker.getAliasedSymbol(sym);
  if (
    hosts.has(sym?.name) &&
    sym.declarations?.some((d) =>
      d.getSourceFile().fileName.replaceAll('\\', '/').endsWith('/packages/ui/src/index.ts'),
    )
  )
    return sym.name;
}
function programIR(file, target, checker, sites, devtools) {
  const statements = [...file.statements],
    plans = new Map();
  let count = 0;
  if (target) {
    const runtime = statements.shift();
    requireShape(
      runtime &&
        ts.isImportDeclaration(runtime) &&
        runtime.moduleSpecifier.text === '@anseronui/ui/jsx-runtime' &&
        !runtime.attributes &&
        !runtime.importClause?.name &&
        !runtime.importClause?.isTypeOnly &&
        runtime.importClause?.namedBindings &&
        ts.isNamedImports(runtime.importClause.namedBindings),
      file,
      'missing runtime import',
    );
    const imports = runtime.importClause.namedBindings.elements.map((e) => [
      e.propertyName?.text,
      e.name.text,
      e.isTypeOnly,
    ]);
    const expected = [
      ['jsx', '__anseronuiJSX', false],
      ['Fragment', '__anseronuiFragment', false],
    ];
    while (
      statements[0] &&
      ts.isVariableStatement(statements[0]) &&
      statements[0].declarationList.declarations[0]?.name.getText().startsWith('__anseronuiPlan')
    ) {
      const st = statements.shift(),
        [d] = st.declarationList.declarations;
      requireShape(
        !st.modifiers &&
          st.declarationList.flags & ts.NodeFlags.Const &&
          st.declarationList.declarations.length === 1 &&
          d.name.getText() === '__anseronuiPlan' + plans.size,
        st,
      );
      const plan = exact(fields(d.initializer), st, 'siteId,nodes,fields');
      const site = string(plan.siteId);
      requireShape(!sites.has(site), st, 'duplicate template site');
      sites.add(site);
      plans.set(d.name.text, plan);
    }
    if (plans.size)
      expected.push(
        ['template', '__anseronuiTemplate', false],
        ['HostTemplate', '__anseronuiHostTemplate', true],
      );
    requireShape(JSON.stringify(imports) === JSON.stringify(expected), runtime, 'wrong JSX ABI bindings');
  }
  function walk(n) {
    if (!target && jsx(n)) {
      count++;
      const el = sourceElement(n, walk);
      const opening = ts.isJsxElement(n) ? n.openingElement : n;
      el.host = hostName(opening.tagName, checker);
      if (devtools) {
        el.debug = opening.tagName?.getText(file) ?? 'Fragment';
        el.key ??= ['id', 'undefined'];
      }
      return el;
    }
    if (
      devtools &&
      ts.isCallExpression(n) &&
      ts.isIdentifier(n.expression) &&
      n.expression.text === 'definePage'
    ) {
      const args = n.arguments.map(walk);
      if (!target && args.length === 2) {
        const component = n.arguments[1];
        args.push(
          textValue(
            ts.isIdentifier(component) || ts.isPropertyAccessExpression(component)
              ? component.getText(file)
              : 'PageComponent',
          ),
        );
      }
      return ['definePage', Boolean(n.questionDotToken), n.typeArguments?.map(walk), args];
    }
    if (target && ts.isCallExpression(n) && ts.isIdentifier(n.expression)) {
      if (n.expression.text === '__anseronuiJSX') return runtimeCall(n, walk, devtools);
      if (n.expression.text === '__anseronuiTemplate') return decodePlan(n, plans, walk, hosts);
    }
    if (ts.isExpressionWithTypeArguments(n))
      return ['generic', walk(n.expression), n.typeArguments?.map(walk)];
    if (ts.isIdentifier(n)) {
      requireShape(!n.text.startsWith('__anseronui'), n, 'reserved lowering name');
      return ['id', n.text];
    }
    if (ts.isStringLiteral(n)) return textValue(n.text);
    if (n.kind === ts.SyntaxKind.TrueKeyword) return ['true'];
    if (ts.isArrayLiteralExpression(n)) return sequence(n.elements.map(walk));
    if (ts.isParenthesizedExpression(n) && ts.isExpressionWithTypeArguments(n.expression))
      return walk(n.expression);
    // Include syntax tokens (operators, modifiers, omitted for-loop slots).
    // A printer may add statement terminators and trailing separators.
    const kids = n.getChildren();
    if (!kids.length) return [n.kind, n.getText()];
    return [
      n.kind,
      ...kids
        .filter(
          (c, i) =>
            !(
              i === kids.length - 1 &&
              (c.kind === ts.SyntaxKind.SemicolonToken || c.kind === ts.SyntaxKind.CommaToken)
            ),
        )
        .map(walk),
    ];
  }
  const tree = statements.map(walk);
  requireShape(!plans.size, file, 'unused plan');
  return { tree, count };
}
function encode(tree, intern) {
  const ops = [];
  function context(x) {
    const children = [];
    function visit(v) {
      if (Array.isArray(v)) return v.map(visit);
      if (!v || typeof v !== 'object') return v;
      const index = children.length;
      children.push(v);
      return { hole: index };
    }
    const shape = visit(x);
    children.forEach(emit);
    return [intern([children.length, shape]), children.length];
  }
  function emit({ tag, attrs, key, children, debug }) {
    const id = context([tag, attrs.map(([k, v]) => [k, v]), children, key, debug]);
    ops.push(['element', ...id]);
  }
  const id = context(tree);
  ops.push(['context', ...id]);
  return ops;
}
export function translation(file, output, optimized = false, checker, devtools = false) {
  const target = ts.createSourceFile(
    file.fileName + '.ts',
    output,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  requireShape(!target.parseDiagnostics.length, target, 'lowered TS parse error');
  const sites = new Set();
  const source = programIR(file, false, optimized ? checker : undefined, sites, devtools);
  if (!source.count) return null;
  const result = programIR(target, true, undefined, sites, devtools);
  if (sites.size) {
    requireShape(optimized, file, 'unexpected template');
    function mark(v, inPlan = false) {
      if (Array.isArray(v)) {
        v.forEach((x) => mark(x));
        return;
      }
      if (!v || typeof v !== 'object') return;
      const site = file.fileName + ':' + v.pos;
      if (sites.delete(site)) inPlan = true;
      if (inPlan) {
        // Host templates hoist static props and keep dynamic slots in source order.
        requireShape(v.host, file, 'unsupported template identity');
        v.tag = ['id', v.host];
        // Templates carry no JSX debug arguments.
        if (devtools) {
          delete v.debug;
          if (v.key?.[0] === 'id' && v.key[1] === 'undefined') v.key = null;
        }
        if (
          v.host === 'Text' &&
          v.children?.[0] === 'array' &&
          v.children.slice(1).every((c) => c[0] === 'string')
        )
          v.children = textValue(
            v.children
              .slice(1)
              .map((c) => c[1])
              .join(''),
          );
        v.attrs = [...v.attrs.filter((p) => p[2]), ...v.attrs.filter((p) => !p[2])];
      }
      v.attrs.forEach((a) => mark(a[1]));
      mark(v.key);
      const children = v.children?.[0] === 'array' ? v.children.slice(1) : [v.children];
      const structural = children.some((c) => !c || Array.isArray(c) || !c.host);
      children.forEach((c) => mark(c, inPlan && !structural));
    }
    mark(source.tree);
    requireShape(!sites.size, file, 'mismatched template site');
  }
  const table = new Map();
  function intern(shape) {
    const s = JSON.stringify(shape);
    if (!table.has(s)) table.set(s, table.size);
    return table.get(s);
  }
  const src = encode(source.tree, intern),
    out = encode(result.tree, intern);
  return { src, out, count: source.count, table: [...table.keys()] };
}
