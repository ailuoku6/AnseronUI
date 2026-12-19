import * as ts from "typescript/unstable/ast";
import { createCompileProgram, type CompileProgram } from "./program.js";
export { createCompileProgram, type CompileProgram } from "./program.js";
import { array, hostTemplate, localComponentReturn, type OptimizationReport } from "./templates.js";
export type { OptimizationReport } from "./templates.js";
import { originalSource, emitMapped, type Fragment, type MappedSource } from "./source-map.js";

export interface CompileDiagnostic { code: string; message: string; line: number; column: number;
  file?: string; component?: string; severity?: "error" | "warning"; stage?: string; facts?: string[]; suggestion?: string; docs?: string;
}
const fixes: Record<string, string> = {
  DYNAMIC_TAG: "Use a named component such as View or Text.",
  DYNAMIC_PROP: "Use explicit property names without namespaces.",
  DYNAMIC_SPREAD: "Pass each known prop by name.",
  HOOK_NOT_TOP_LEVEL: "Call the Hook at the top level. Move conditional logic into its callback.",
  HOOK_AFTER_EARLY_RETURN: "Move the Hook before the early return or extract a separate component.",
  HOOK_OUTSIDE_COMPONENT: "Move the Hook into a component or custom Hook.",
  TSX_PARSE: "Fix the TSX syntax at this location first.",
};
function context(node: ts.Node): string | undefined {
  for (let p = node.parent; p; p = p.parent) {
    if (ts.isFunctionDeclaration(p) && p.name) return p.name.text;
    if (ts.isVariableDeclaration(p) && p.initializer && (ts.isArrowFunction(p.initializer) || ts.isFunctionExpression(p.initializer))) return p.name.getText();
  }
}
function exitIn(node: ts.Node): ts.ReturnStatement | undefined {
  if (ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node) || ts.isMethodDeclaration(node) || ts.isGetAccessorDeclaration(node) || ts.isSetAccessorDeclaration(node) || ts.isConstructorDeclaration(node)) return;
  return ts.isReturnStatement(node) ? node : node.forEachChild(exitIn);
}
export interface CompileResult { source: string; diagnostics: CompileDiagnostic[]; mapped: MappedSource; optimizations: OptimizationReport[] }

/** P0 TSX lowering. It preserves TS type syntax for the subsequent static compiler. */
export function lowerTSX(source: string, fileName = "page.tsx", options: { devtools?: boolean; program?: CompileProgram; optimize?: boolean } = {}): CompileResult {
  const shared = options.program?.getSourceFile(fileName);
  const owned = shared?.text === source ? undefined : createCompileProgram([fileName], { noLib: true, noResolve: true }, { [fileName]: source });
  try {
    const program = owned ?? options.program!;
    const file = program.getSourceFile(fileName)!;
    const optimizations: OptimizationReport[] = [];
    const checker = owned ? undefined : program.getTypeChecker();
    const diagnostics: CompileDiagnostic[] = [];
    let usedJSX = false;
    const report = (node: ts.Node, code: string, message: string, facts: string[] = []): void => {
      const location = file.getLineAndCharacterOfPosition(node.getStart(file));
      diagnostics.push({ code, message, stage: "tsx", severity: "error", file: fileName, component: context(node),
        facts, suggestion: fixes[code], docs: "docs/reference/typescript.md", line: location.line + 1, column: location.character + 1 });
    };

    const inspectHooks = (node: ts.Node, inFunction = false, guarded = false, early?: ts.ReturnStatement): void => {
      const isFunction = ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node) || ts.isMethodDeclaration(node);
      if (isFunction) {
        const name = "name" in node && node.name && ts.isIdentifier(node.name) ? node.name.text
          : ts.isVariableDeclaration(node.parent) && ts.isIdentifier(node.parent.name) ? node.parent.name.text : "";
        // A named component/custom Hook returned by a factory has its own Hook
        // order. Ordinary nested callbacks still cannot call Hooks.
        const ownScope = !inFunction || /^[A-Z]/.test(name) || /^use[A-Z]/.test(name);
        node.forEachChild(child => inspectHooks(child, true, !ownScope));
        return;
      }
      if (ts.isBlock(node)) {
        for (const statement of node.statements) {
          inspectHooks(statement, inFunction, guarded, early);
          early ??= exitIn(statement);
        }
        return;
      }
      if (ts.isBinaryExpression(node) && [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken,
        ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.AmpersandAmpersandEqualsToken, ts.SyntaxKind.BarBarEqualsToken,
        ts.SyntaxKind.QuestionQuestionEqualsToken].includes(node.operatorToken.kind)) {
        inspectHooks(node.left, inFunction, guarded, early);
        inspectHooks(node.right, inFunction, true, early);
        return;
      }
      if (ts.isCallExpression(node) && (ts.isIdentifier(node.expression) || ts.isPropertyAccessExpression(node.expression))) {
        const symbol = checker?.getSymbolAtLocation(ts.isIdentifier(node.expression) ? node.expression : node.expression.name);
        const handle = symbol?.declarations[0];
        const decl = handle?.kind === ts.SyntaxKind.ImportSpecifier ? handle.resolve() : undefined;
        const name = decl && ts.isImportSpecifier(decl) ? (decl.propertyName ?? decl.name).text
          : ts.isIdentifier(node.expression) ? node.expression.text : node.expression.name.text;
        const method = ts.isPropertyAccessExpression(node.expression);
        const namespace = method && ts.isPropertyAccessExpression(node.expression) && checker?.getSymbolAtLocation(node.expression.expression)?.declarations.some(d => d.kind === ts.SyntaxKind.NamespaceImport);
        if (/^use[A-Z]/.test(name) && (!method || namespace)) {
          if (!inFunction) report(node, "HOOK_OUTSIDE_COMPONENT", "Hooks require a component or custom Hook");
          else if (guarded) report(node, "HOOK_NOT_TOP_LEVEL", "Hooks must run in a fixed top-level order");
          else if (early) report(node, "HOOK_AFTER_EARLY_RETURN", "A return path bypasses " + name,
            ["return at line " + (file.getLineAndCharacterOfPosition(early.getStart(file)).line + 1), name + " runs on the continuing path"]);
        }
      }
      const isGuard = ts.isIfStatement(node) || ts.isForStatement(node) || ts.isForOfStatement(node) || ts.isForInStatement(node) || ts.isWhileStatement(node) || ts.isDoStatement(node) || ts.isSwitchStatement(node) || ts.isConditionalExpression(node) || ts.isTryStatement(node);
      node.forEachChild(child => inspectHooks(child, inFunction, guarded || isGuard, early));
    };
    for (const diagnostic of program.project.program.getSyntacticDiagnostics(file.fileName)) {
      const location = file.getLineAndCharacterOfPosition(diagnostic.pos);
      diagnostics.push({ code: "TSX_PARSE", stage: "tsx", severity: "error", file: fileName, facts: [], suggestion: fixes.TSX_PARSE, docs: "docs/reference/typescript.md", message: diagnostic.text, line: location.line + 1, column: location.character + 1 });
    }
    const original = originalSource(source, fileName);
    if (diagnostics.length) return { source, mapped: original, diagnostics, optimizations };
    inspectHooks(file);

    const plans: string[] = [];
    function visit(node: ts.Node): Fragment {
      if (options.devtools && ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "definePage" && node.arguments.length === 2) {
        const [page, component] = node.arguments;
        const name = ts.isIdentifier(component) || ts.isPropertyAccessExpression(component) ? component.getText(file) : "PageComponent";
        return [{ start: node.getStart(file), end: page.getStart(file) }, visit(page), ", ", visit(component), ", ", JSON.stringify(name), ")"];
      }
      if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
        if (checker && options.optimize !== false && localComponentReturn(file, node, checker, program)) {
          const plan = hostTemplate(file, node, checker, visit, plans.length);
          if (plan) { plans.push(plan.declaration); optimizations.push(plan.report); usedJSX = true; return plan.expression; }
          optimizations.push({ siteId: file.fileName + ':' + node.pos, mode: 'fallback', reason: 'dynamic-structure-or-unknown-value', nodes: 0, slots: 0 });
        }
        return ts.isJsxElement(node) ? element(node.openingElement, node.children) : element(node, []);
      }
      if (ts.isJsxFragment(node)) return element(undefined, node.children);
      // Only rewrite the outermost matching descendants. Keep all other syntax,
      // including comments, generics and type annotations, in its original range.
      // Leading whitespace should affect stack locations only, not the emitted program.
      let start = node === file ? source.length - source.trimStart().length : node.getStart(file);
      const result: Fragment[] = [];
      function scan(child: ts.Node): void {
        if (ts.isJsxElement(child) || ts.isJsxSelfClosingElement(child) || ts.isJsxFragment(child) ||
            options.devtools && ts.isCallExpression(child) && ts.isIdentifier(child.expression) && child.expression.text === "definePage") {
          result.push({ start, end: child.getStart(file) }, visit(child));
          start = child.end;
        } else child.forEachChild(scan);
      }
      node.forEachChild(scan);
      result.push({ start, end: node.end });
      return result;
    }
    function element(opening: ts.JsxOpeningElement | ts.JsxSelfClosingElement | undefined, children: readonly ts.JsxChild[]): Fragment {
      usedJSX = true;
      const name = opening?.tagName;
      let tag = name?.getText(file) ?? "__anseronuiFragment";
      if (name && ts.isIdentifier(name)) {
        if (/^[a-z]/.test(name.text)) report(name, "DYNAMIC_TAG", "Use a statically named component");
      } else if (name && !(ts.isPropertyAccessExpression(name) && ts.isIdentifier(name.expression))) {
        report(name, "DYNAMIC_TAG", "Unsupported JSX tag shape");
        tag = "__unsupportedTag";
      }
      if (opening?.typeArguments?.length) tag = "(" + tag + "<" + opening.typeArguments.map(t => t.getText(file)).join(", ") + ">)";
      const fields: Fragment[] = [];
      let key: Fragment | undefined;
      for (const attribute of opening?.attributes.properties ?? []) {
        if (ts.isJsxSpreadAttribute(attribute)) {
          report(attribute, "DYNAMIC_SPREAD", "P0 requires explicit, statically named props");
          continue;
        }
        if (!ts.isIdentifier(attribute.name)) {
          report(attribute, "DYNAMIC_PROP", "Namespaced JSX props are unsupported");
          continue;
        }
        const init = attribute.initializer;
        const value = !init ? "true" : ts.isStringLiteral(init) ? JSON.stringify(init.text)
          : ts.isJsxExpression(init) ? init.expression ? visit(init.expression) : "undefined" : visit(init);
        const prop = attribute.name.text;
        if (prop === "key") key = value;
        else fields.push([prop, ": ", value]);
      }
      const values: Fragment[] = [];
      for (const child of children) {
        if (ts.isJsxText(child)) {
          const text = child.getText(file).replace(/\s*\n\s*/g, " ");
          if (text.trim()) values.push(JSON.stringify(text));
        } else if (ts.isJsxExpression(child)) {
          if (child.expression) values.push(visit(child.expression));
        } else values.push(visit(child));
      }
      if (values.length) fields.push(["children: ", values.length === 1 ? values[0] : array(values)]);
      return ["__anseronuiJSX(", tag, ", { ", ...fields.map((field, i) => i ? [", ", field] : field), " }",
        key || options.devtools ? [", ", key ?? "undefined"] : "",
        options.devtools ? [", ", JSON.stringify(name?.getText(file) ?? "Fragment")] : "", ")"];
    }
    const content = visit(file);
    const imports = usedJSX ? 'import { jsx as __anseronuiJSX, Fragment as __anseronuiFragment' +
      (plans.length ? ', template as __anseronuiTemplate, type HostTemplate as __anseronuiHostTemplate' : '') +
      ' } from "@anseronui/ui/jsx-runtime";\n' : '';
    const mapped = emitMapped(original, [imports, ...plans, content]);
    return { source: mapped.source, diagnostics, mapped, optimizations };
  } finally { owned?.dispose(); }
}
