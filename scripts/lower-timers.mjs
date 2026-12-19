import * as ts from 'typescript/unstable/ast';
import { createCompileProgram } from '../packages/ui-compiler/src/program.ts';
import { emitMapped, originalSource } from '../packages/ui-compiler/src/source-map.ts';

/** Bind only unshadowed global timer names. Never rewrite local/imported bindings. */
export function lowerTimers(source, fileName, mapped) {
  if (!/\b(?:setTimeout|clearTimeout)\b/.test(source)) return mapped ?? source;
  const program = createCompileProgram([fileName], { noLib: true, noResolve: true }, { [fileName]: source });
  try {
    const file = program.getSourceFile(fileName);
    const checker = program.getTypeChecker();
    const names = new Map([['setTimeout', '__anseronuiSetTimeout'], ['clearTimeout', '__anseronuiClearTimeout']]);
    // Avoid collisions with user identifiers, including unused local declarations.
    for (const [name, value] of names) {
      let alias = value;
      while (new RegExp('\\b' + alias + '\\b').test(source)) alias += '_';
      names.set(name, alias);
    }
    const used = new Set();
    let start = 0;
    const parts = [];
    const replace = (node, name, prefix = '') => {
      used.add(name);
      parts.push({ start, end: node.getStart(file) }, prefix + names.get(name));
      start = node.end;
    };
    const visit = node => {
      if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression) &&
          node.expression.text === 'globalThis' && !checker.getSymbolAtLocation(node.expression)?.declarations?.length && names.has(node.name.text)) return replace(node, node.name.text);
      if (ts.isShorthandPropertyAssignment(node) && names.has(node.name.text) && !checker.getShorthandAssignmentValueSymbol(node)) {
        return replace(node, node.name.text, node.name.text + ': ');
      }
      if (ts.isIdentifier(node) && names.has(node.text) && !checker.getSymbolAtLocation(node)) {
        const parent = node.parent;
        const propertyName = (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
          ((ts.isPropertyAssignment(parent) || ts.isMethodDeclaration(parent) || ts.isPropertySignatureDeclaration(parent)) && parent.name === node);
        if (!propertyName) return replace(node, node.text);
      }
      node.forEachChild(visit);
    };
    visit(file);
    if (!used.size) return mapped ?? source;
    const imports = [...used].map(name => name + ' as ' + names.get(name)).join(', ');
    const output = emitMapped(mapped ?? originalSource(source, fileName),
      ['import { ' + imports + ' } from "@anseronui/ui";\n', ...parts, { start, end: source.length }]);
    return mapped ? output : output.source;
  } finally { program.dispose(); }
}
