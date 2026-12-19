import * as ts from 'typescript/unstable/ast';
import { SymbolFlags, TypeFlags, type Type, type Checker } from 'typescript/unstable/sync';
import type { CompileProgram } from './program.js';
import type { Fragment } from './source-map.js';
export interface OptimizationReport { siteId: string; mode: 'template' | 'fallback'; reason?: string; nodes: number; slots: number }
export interface TemplateLowering { expression: Fragment; declaration: string; report: OptimizationReport }
function literal(node: ts.Expression): boolean {
  if (ts.isStringLiteral(node) || ts.isNumericLiteral(node) || node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword || node.kind === ts.SyntaxKind.NullKeyword) return true;
  if (ts.isPrefixUnaryExpression(node) && (node.operator === ts.SyntaxKind.MinusToken || node.operator === ts.SyntaxKind.PlusToken)) return ts.isNumericLiteral(node.operand);
  if (ts.isObjectLiteralExpression(node)) return node.properties.every(p => ts.isPropertyAssignment(p) && !ts.isComputedPropertyName(p.name) && p.name.getText() !== '__proto__' && literal(p.initializer));
  if (ts.isArrayLiteralExpression(node)) return node.elements.every(p => ts.isExpression(p) && literal(p));
  return false;
}
function origin(checker: Checker, node: ts.Node): string | null {
  let symbol = checker.getSymbolAtLocation(node);
  if (symbol?.flags && symbol.flags & SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
  if (!symbol?.declarations?.some(d => /packages\/ui\/src\/index\.ts$/.test(d.path.replaceAll('\\', '/')))) return null;
  return symbol.name;
}
function primitive(checker: Checker, node: ts.Expression): boolean {
  const check = (type: Type): boolean => type.isUnionType() ? type.getTypes().every(check) : Boolean(type.flags & (TypeFlags.StringLike | TypeFlags.NumberLike | TypeFlags.BooleanLike | TypeFlags.Null | TypeFlags.Undefined));
  const type = checker.getTypeAtLocation(node);
  return !!type && check(type);
}
/** Limit allocation elimination to local components whose only references in
 * the Program are JSX tags and definePage registration. Unknown/escaped values
 * keep normal JSX objects. Type annotations alone never prove getter purity. */
export function localComponentReturn(file: ts.SourceFile, node: ts.Node, checker: Checker, program: CompileProgram): boolean {
  let parent = node.parent;
  if (ts.isReturnStatement(parent)) parent = parent.parent;
  if (ts.isBlock(parent)) parent = parent.parent;
  if (!ts.isFunctionDeclaration(parent) && !ts.isArrowFunction(parent) && !ts.isFunctionExpression(parent)) return false;
  const declaration = parent;
  let name: ts.Identifier | undefined = ts.isFunctionDeclaration(declaration) && declaration.name ? declaration.name
    : ts.isVariableDeclaration(declaration.parent) && ts.isIdentifier(declaration.parent.name) ? declaration.parent.name : undefined;
  if (!name) return false;
  let statement: ts.Node = declaration;
  while (statement.parent && !ts.isSourceFile(statement.parent)) statement = statement.parent;
  if ('modifiers' in statement && (statement as ts.FunctionDeclaration).modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword || m.kind === ts.SyntaxKind.DefaultKeyword)) return false;
  const owner = checker.getSymbolAtLocation(name); if (!owner) return false;
  let safe = true;
  for (const source of program.getSourceFiles()) {
    if (!source.text.includes(name.text) || source.isDeclarationFile || source.fileName.includes('node_modules')) continue;
    const scan = (entry: ts.Node): void => {
      if (!safe) return;
      if (ts.isIdentifier(entry) && entry !== name && entry.text === name.text && checker.getSymbolAtLocation(entry)?.id === owner.id) {
        const p = entry.parent;
        const jsx = (ts.isJsxOpeningElement(p) || ts.isJsxClosingElement(p) || ts.isJsxSelfClosingElement(p)) && p.tagName === entry;
        const page = ts.isCallExpression(p) && p.arguments[1] === entry && origin(checker, p.expression) === 'definePage';
        if (!jsx && !page) { safe = false; return; }
      }
      entry.forEachChild(scan);
    }; scan(source);
  }
  return safe;
}
export function hostTemplate(file: ts.SourceFile, root: ts.JsxElement | ts.JsxSelfClosingElement, checker: Checker,
  lower: (expression: ts.Expression) => Fragment, index: number): TemplateLowering | null {
  const inputs: Fragment[] = [], fields: string[] = [], nodes: string[] = [];
  const slot = (node: number, field: string, expression: Fragment): void => {
    fields.push('{ node: ' + node + ', field: ' + JSON.stringify(field) + ', input: ' + inputs.length + ' }');
    inputs.push(expression);
  };
  const hosts = ['View', 'Text', 'TextInput', 'RichText', 'ScrollView'];
  const host = (element: ts.JsxElement | ts.JsxSelfClosingElement) =>
    origin(checker, (ts.isJsxElement(element) ? element.openingElement : element).tagName);
  const build = (element: ts.JsxElement | ts.JsxSelfClosingElement): number | null => {
    const opening = ts.isJsxElement(element) ? element.openingElement : element;
    const tag = host(element);
    if (!tag || !hosts.includes(tag)) return null;
    const id = nodes.length;
    nodes.push('');
    const props: string[] = [];
    let key = 'null';
    for (const attr of opening.attributes.properties) {
      if (!ts.isJsxAttribute(attr) || !ts.isIdentifier(attr.name)) return null;
      const name = attr.name.text;
      if (name === 'children') return null;
      const init = attr.initializer;
      const value = init && ts.isJsxExpression(init) ? init.expression : init;
      if (init && !value) return null;
      if (!value || literal(value)) {
        const text = !value ? 'true' : ts.isStringLiteral(value) ? JSON.stringify(value.text) : value.getText(file);
        if (name === 'key') key = text;
        else props.push(name + ': ' + text);
      } else if (name === 'key' || !init || !ts.isJsxExpression(init)) return null;
      else slot(id, name, lower(value));
    }
    const children: number[] = [], content: Fragment[] = [];
    const sourceChildren = ts.isJsxElement(element) ? element.children : [];
    const structural = tag !== 'Text' && sourceChildren.some(child =>
      ts.isJsxExpression(child) && Boolean(child.expression) ||
      (ts.isJsxElement(child) || ts.isJsxSelfClosingElement(child)) && !hosts.includes(host(child) ?? '') || ts.isJsxFragment(child));
    let staticText = '', dynamic = false;
    for (const child of sourceChildren) {
      if (ts.isJsxText(child)) {
        const text = child.getText(file).replace(/\s*\n\s*/g, ' ');
        if (text.trim()) { content.push(JSON.stringify(text)); staticText += text; }
      } else if (ts.isJsxExpression(child)) {
        const expr = child.expression;
        if (!expr) continue;
        if (!structural && !primitive(checker, expr)) return null;
        if (ts.isStringLiteral(expr)) staticText += expr.text;
        else dynamic = true;
        content.push(lower(expr));
      } else if (structural) content.push(lower(child));
      else if (ts.isJsxElement(child) || ts.isJsxSelfClosingElement(child)) {
        const nested = build(child);
        if (nested === null) return null;
        children.push(nested);
      } else return null;
    }
    let text = '';
    if (structural) slot(id, 'children', array(content));
    else if (content.length) {
      if (tag !== 'Text' || children.length) return null;
      if (!dynamic) text = ', text: ' + JSON.stringify(staticText);
      else slot(id, 'children', content.length === 1 ? content[0] : array(content));
    }
    nodes[id] = '{ tag: ' + JSON.stringify(tag) + ', key: ' + key + ', props: { ' + props.join(', ') +
      ' }, children: [' + children.join(', ') + ']' + text + ' }';
    return id;
  };
  if (build(root) === null) return null;
  const siteId = file.fileName + ':' + root.pos;
  const name = '__anseronuiPlan' + index;
  const declaration = 'const ' + name + ': __anseronuiHostTemplate = { siteId: ' + JSON.stringify(siteId) +
    ', nodes: [' + nodes.join(', ') + '], fields: [' + fields.join(', ') + '] };\n';
  return { expression: ['__anseronuiTemplate(' + name + ', ', array(inputs), ')'], declaration,
    report: { siteId, mode: 'template', nodes: nodes.length, slots: inputs.length } };
}

export function array(values: Fragment[]): Fragment {
  return ['[', ...values.map((value, i) => i ? [', ', value] : value), ']'];
}
