import { SymbolFlags } from 'typescript/unstable/sync';
import * as ts from 'typescript/unstable/ast';
import { parseSource } from './syntax.mjs';
import { max, requireProof as need } from './terms.mjs';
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
    claims,
    invariants,
    requires,
    initial,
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
  const features = new Set();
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
  // Only adapted state transitions need a state shape. Ordinary contracts
  // are typed, bounded and lowered by ts2lean on the original declaration.
  function shape(t, depth = 0) {
      need(t && depth < 10, 'missing or recursive parameter type');
      if (t.kind === ts.SyntaxKind.NumberKeyword) return {kind:'number'};
      if (t.kind === ts.SyntaxKind.BooleanKeyword) return {kind:'boolean'};
      if (ts.isParenthesizedTypeNode(t)) return shape(t.type, depth + 1);
      if (ts.isTypeOperatorNode(t) && t.operator === ts.SyntaxKind.ReadonlyKeyword)
        return shape(t.type, depth + 1);
      if (ts.isTypeReferenceNode(t) && ts.isIdentifier(t.typeName)) {
        const name = t.typeName.text;
        const ref = resolve(t.typeName, (n) => ts.isTypeAliasDeclaration(n) || ts.isInterfaceDeclaration(n));
        need(
          ref && !ref.typeParameters && !ref.heritageClauses && !t.typeArguments,
          'unknown or generic type ' + name,
        );
        return shape(ts.isTypeAliasDeclaration(ref) ? ref.type : ref, depth + 1);
      }
      if (ts.isTypeLiteralNode(t) || ts.isInterfaceDeclaration(t)) {
        features.add('record');
        return {kind:'record', fields:new Map(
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
        )};
      }
      const choices = ts.isUnionTypeNode(t) ? t.types : [t];
      if (choices.every((c) => ts.isLiteralTypeNode(c) && ts.isStringLiteral(c.literal)))
        return {kind:'string'};
      throw Error('Unsupported transition parameter type ' + t.getText());
  }
  const model = page ? 'page' : stateful ? 'reducer' : asyncFn(fn) ? 'async' : 'function';
  const info = {
    ...opts, model,
    capturesSnapshot: page?.captured,
    events: page?.handlers.map((h) => h.label),
    ...(stateful ? { history: 'all finite event sequences' } : {}),
  };
  const shapes = stateful ? (page ? [page.type] : fn.parameters.map(p => p.type)).map(t => shape(t)) : [];
  const plan = adapt({fn, opts, page, shapes, names, resolve, expression});
  need(plan, 'unsupported transition shape');
  return { ...info, calls: plan.calls, features: [...features], plan };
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
