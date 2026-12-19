import * as factory from 'typescript/unstable/ast/factory';
import * as ts from 'typescript/unstable/ast';
import { requireProof as need } from './terms.mjs';

// Every invocation of an updater is a separate transition. Quantifying over
// all event sequences also covers repeats, batching and disabled controls.
export function pageUpdates(fn) {
  const [decl, render, ...rest] = fn.body.statements;
  need(
    !rest.length &&
      decl &&
      render &&
      ts.isVariableStatement(decl) &&
      decl.declarationList.flags & ts.NodeFlags.Const &&
      decl.declarationList.declarations.length === 1 &&
      ts.isReturnStatement(render) &&
      render.expression,
    'page must declare one useState slot and return JSX',
  );
  const [{ name: binding, initializer: call }] = decl.declarationList.declarations;
  need(
    ts.isArrayBindingPattern(binding) &&
      binding.elements.length === 2 &&
      binding.elements.every(
        (e) => ts.isBindingElement(e) && ts.isIdentifier(e.name) && !e.initializer && !e.dotDotDotToken,
      ) &&
      call &&
      ts.isCallExpression(call) &&
      ts.isIdentifier(call.expression) &&
      !call.questionDotToken &&
      call.arguments.length === 1,
    'expected [state, setter] = useState(initial)',
  );
  const imported = fn
    .getSourceFile()
    .statements.some(
      (s) =>
        ts.isImportDeclaration(s) &&
        ['@anseronui/ui', 'anseronui/ui'].includes(s.moduleSpecifier.text) &&
        s.importClause?.namedBindings &&
        ts.isNamedImports(s.importClause.namedBindings) &&
        s.importClause.namedBindings.elements.some(
          (e) => e.name.text === call.expression.text && (e.propertyName ?? e.name).text === 'useState',
        ),
    );
  need(imported, 'useState must be imported from AnseronUI');
  const [name, setter] = binding.elements.map((e) => e.name.text);
  need(!['result', 'event'].includes(name), 'reserved name');
  const initial = call.arguments[0];
  const type =
    call.typeArguments?.[0] ??
    factory.createKeywordTypeNode(
      [ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword].includes(initial.kind)
        ? ts.SyntaxKind.BooleanKeyword
        : ts.SyntaxKind.NumberKeyword,
    );
  const handlers = [];
  let captured = false;
  function detect(n) {
    if (ts.isIdentifier(n) && n.text === name) captured = true;
    n.forEachChild(detect);
  }
  function walk(n) {
    if (ts.isJsxSpreadAttribute(n)) need(false, 'spread page props');
    if (
      ts.isDeleteExpression(n) ||
      ts.isPostfixUnaryExpression(n) ||
      (ts.isPrefixUnaryExpression(n) &&
        [ts.SyntaxKind.PlusPlusToken, ts.SyntaxKind.MinusMinusToken].includes(n.operator)) ||
      (ts.isBinaryExpression(n) && ts.isAssignmentOperator(n.operatorToken.kind))
    )
      need(false, 'page assignments outside a pure update');
    if (ts.isIdentifier(n) && n.text === setter) {
      const set = n.parent;
      need(
        ts.isCallExpression(set) &&
          set.expression === n &&
          !set.questionDotToken &&
          set.arguments.length === 1,
        'setter escapes the event handler',
      );
      const handler =
        ts.isExpressionStatement(set.parent) &&
        ts.isBlock(set.parent.parent) &&
        set.parent.parent.statements.length === 1
          ? set.parent.parent.parent
          : set.parent;
      need(
        ts.isArrowFunction(handler) &&
          !handler.parameters.length &&
          !handler.modifiers &&
          ts.isJsxExpression(handler.parent) &&
          ts.isJsxAttribute(handler.parent.parent),
        'use a direct, zero-argument JSX event handler',
      );
      const attr = handler.parent.parent;
      need(/^on[A-Z]/.test(attr.name.getText()), 'expected event prop');
      const id = attr.parent.properties.find(
        (p) => ts.isJsxAttribute(p) && p.name.getText() === 'testID',
      )?.initializer;
      const update = set.arguments[0];
      let value = update,
        param;
      if (ts.isArrowFunction(update)) {
        const [p] = update.parameters;
        need(
          !update.modifiers &&
            update.parameters.length === 1 &&
            ts.isIdentifier(p.name) &&
            !p.initializer &&
            !p.dotDotDotToken,
          'functional updater expected',
        );
        param = p.name.text;
        value = update.body;
      }
      if (param !== name) detect(value);
      handlers.push({
        value,
        param,
        label: (id && ts.isStringLiteral(id) ? id.text : handlers.length) + '.' + attr.name.getText(),
      });
    }
    n.forEachChild(walk);
  }
  walk(render.expression);
  need(handlers.length, 'no setter events found');
  return { name, type, initial, handlers, captured };
}
