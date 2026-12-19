import { Ts7Host } from "../../src/frontend/ts7/program-adapter.js";
import { symbolName, symbolNameOf } from "../../src/frontend/ts7/semantic-model.js";
// The official TypeScript 7 SDK and ScriptC's RPC adapter decode the same
// fixtures independently. Compare observable results, including object identity.
import { DiagnosticCategory } from "typescript/unstable/sync";
import { afterAll, expect, test } from "vitest";
import {
  ad,
  buildTwoWorlds,
  canonTypeText,
  sdk,
  walkBoth,
} from "./harness.js";
import type { TwoWorlds } from "./harness.js";
import { ALL_BATTERIES } from "./fixtures.js";

const host = new Ts7Host();
const worldsByName = new Map<string, TwoWorlds>();
for (const battery of ALL_BATTERIES) {
  worldsByName.set(battery.name, buildTwoWorlds(battery.sources, host));
}
afterAll(() => {
  for (const w of worldsByName.values()) w.dispose();
  host.close();
});

/* The census's guard surface (census-ts-members.tsv), by name — called on
 * every node of every walk in both worlds. */
const CENSUS_GUARDS = [
  "isIdentifier",
  "isPropertyAccessExpression",
  "isPropertyAssignment",
  "isStringLiteral",
  "isSpreadElement",
  "isObjectLiteralExpression",
  "isParenthesizedExpression",
  "isInterfaceDeclaration",
  "isClassDeclaration",
  "isCallExpression",
  "isExpressionStatement",
  "isShorthandPropertyAssignment",
  "isArrowFunction",
  "isArrayLiteralExpression",
  "isFunctionExpression",
  "isElementAccessExpression",
  "isVariableDeclaration",
  "isSpreadAssignment",
  "isNumericLiteral",
  "isMethodDeclaration",
  "isFunctionDeclaration",
  "isBinaryExpression",
  "isSourceFile",
  "isNoSubstitutionTemplateLiteral",
  "isComputedPropertyName",
  "isVariableStatement",
  "isVariableDeclarationList",
  "isImportDeclaration",
  "isAsExpression",
  "isStringLiteralLike",
  "isPrefixUnaryExpression",
  "isObjectBindingPattern",
  "isGetAccessorDeclaration",
  "isArrayBindingPattern",
  "isSetAccessorDeclaration",
  "isNamespaceImport",
  "isBreakStatement",
  "isBlock",
  "isTypeOfExpression",
  "isNewExpression",
  "isModuleDeclaration",
  "isGetAccessor",
  "isExportDeclaration",
  "isConditionalExpression",
  "isRegularExpressionLiteral",
  "isParameter",
  "isNonNullExpression",
  "isFunctionLike",
  "isBindingElement",
  "isReturnStatement",
  "isPostfixUnaryExpression",
  "isOmittedExpression",
  "isForStatement",
  "isForOfStatement",
  "isForInStatement",
  "isExportAssignment",
  "isWhileStatement",
  "isTypeAliasDeclaration",
  "isThrowStatement",
  "isTemplateExpression",
  "isSwitchStatement",
  "isSetAccessor",
  "isPropertyDeclaration",
  "isNamedImports",
  "isImportSpecifier",
  "isImportClause",
  "isEmptyStatement",
  "isDoStatement",
  "isContinueStatement",
  "isCaseClause",
  "isAwaitExpression",
  "isAccessor",
  "isVoidExpression",
  "isTypePredicateNode",
  "isTypeNode",
  "isTryStatement",
  "isTaggedTemplateExpression",
  "isSemicolonClassElement",
  "isSatisfiesExpression",
  "isPropertySignature",
  "isPrivateIdentifier",
  "isNamespaceExport",
  "isIndexSignatureDeclaration",
  "isImportEqualsDeclaration",
  "isIfStatement",
  "isDeleteExpression",
  "isDefaultClause",
  "isConstructorDeclaration",
  "isBigIntLiteral",
] as const;

const guards = {
  ...sdk,
  isFunctionLike: (n: sdk.Node) => sdk.isSignatureDeclaration(n) || sdk.isJSDocSignature(n),
  isParameter: sdk.isParameterDeclaration,
  isPropertySignature: sdk.isPropertySignatureDeclaration,
  isStringLiteralLike: sdk.isStringLiteralLikeNode,
  isGetAccessor: sdk.isGetAccessorDeclaration,
  isSetAccessor: sdk.isSetAccessorDeclaration,
  isAccessor: sdk.isAccessorDeclaration,
};

for (const battery of ALL_BATTERIES) {
  const w = worldsByName.get(battery.name)!;
  const { checker, program } = w.sdk;
  test(battery.name + ": SDK and adapter agree on spans, guards, flags and modifiers", () => {
    for (const file of w.files) {
      const { nodes, native } = walkBoth(w, file);
      expect(native.length).toBe(nodes.length);
      nodes.forEach((node, i) => {
        const decoded = native[i]!;
        expect([decoded.kind, decoded.pos, decoded.end, decoded.flags]).toEqual(
          [node.kind, node.pos, node.end, node.flags]);
        for (const key of CENSUS_GUARDS) {
          if (ad[key](decoded) !== guards[key](node)) throw new Error(file + "#" + i + " " + key);
        }
        const mods = "modifiers" in node ? (node.modifiers as readonly sdk.Node[] | undefined) : undefined;
        expect((ad.getModifiers(decoded as never) ?? []).map(m => m.kind)).toEqual(
          (mods ?? []).filter(m => !sdk.isDecorator(m)).map(m => m.kind));
        if (sdk.isVariableDeclaration(node)) {
          expect(ad.getCombinedNodeFlags(decoded) & ad.NodeFlags.BlockScoped)
            .toBe(node.parent.flags & sdk.NodeFlags.BlockScoped);
        }
        for (const modifier of mods ?? []) {
          const flag = sdk.formatSyntaxKind(modifier.kind).replace(/Keyword$/, "");
          if (["Async", "Static", "Export", "Private", "Readonly", "Default", "Abstract"].includes(flag))
            expect(ad.getCombinedModifierFlags(decoded as never) & ad.ModifierFlags[flag as keyof typeof ad.ModifierFlags]).toBeTruthy();
        }
      });
    }
  });

  test(battery.name + ": diagnostics match including spans and categories", () => {
    const expected = [...program.getConfigFileParsingDiagnostics(), ...program.getProgramDiagnostics(),
      ...program.getGlobalDiagnostics(), ...program.getSyntacticDiagnostics(), ...program.getSemanticDiagnostics()];
    const shape = (d: { code: number; pos: number; end: number; category: number }) =>
      [d.code, d.pos, d.end, d.category === DiagnosticCategory.Error].join("/");
    const actual = ad.getPreEmitDiagnostics(w.p7);
    expect(actual.map(shape).sort()).toEqual(expected.map(shape).sort());
    for (const { code, start } of battery.extraDiags7)
      expect(actual.some(d => d.code === code && d.pos === start)).toBe(true);
  });

  test(battery.name + ": type strings, tuple/array predicates and symbol identity", () => {
    const symbols = new Map();
    const reverse = new Map();
    for (const file of w.files) {
      const { nodes, native } = walkBoth(w, file);
      const types = checker.getTypeAtLocation(nodes);
      nodes.forEach((node, i) => {
        const decoded = native[i]!;
        if (sdk.isExpression(node) || sdk.isIdentifier(node)) {
          const type = types[i];
          const result = w.c7.getTypeAtLocation(decoded);
          expect(result ? canonTypeText(w.c7.typeToString(result)) : "any", node.getText())
            .toBe(type ? canonTypeText(checker.typeToString(type)) : "any");
          if (type && result) {
            expect(w.c7.isTupleType(result)).toBe(checker.isTupleType(type));
            expect(w.c7.isArrayType(result)).toBe(checker.isArrayType(type));
          }
        }
        if (!sdk.isIdentifier(node)) return;
        const symbol = checker.getSymbolAtLocation(node);
        const actual = w.c7.getSymbolAtLocation(decoded);
        expect(symbolNameOf(actual)).toBe(symbol?.name);
        if (!symbol || !actual) return;
        if (symbols.has(symbol)) expect(symbols.get(symbol)).toBe(actual);
        if (reverse.has(actual)) expect(reverse.get(actual)).toBe(symbol);
        symbols.set(symbol, actual);
        reverse.set(actual, symbol);
      });
    }
  });
}

test("binding holes and expression elisions keep distinct representations", () => {
  const w = worldsByName.get("rich")!;
  const { native } = walkBoth(w, w.files[0]!);
  expect(native.some(n => ad.isBindingElement(n) && !n.name)).toBe(true);
  expect(native.some(ad.isOmittedExpression)).toBe(true);
});

test("awaited types agree with the SDK type of the enclosing await expression", () => {
  const w = worldsByName.get("async")!;
  const { nodes, native } = walkBoth(w, w.files[0]!);
  const results: string[] = [];
  nodes.forEach((node, i) => {
    const decoded = native[i]!;
    if (!sdk.isAwaitExpression(node) || !ad.isAwaitExpression(decoded)) return;
    const input = w.c7.getTypeAtLocation(decoded.expression)!;
    const actual = w.c7.getAwaitedType(input) ?? input;
    const expected = w.sdk.checker.typeToString(w.sdk.checker.getTypeAtLocation(node)!);
    if (node.expression.getText() === "ret()") {
      // The adapter cannot synthesize a fresh union. The lowering uses
      // the original type when getAwaitedType cannot unwrap every arm.
      expect(w.c7.getAwaitedType(input)).toBeUndefined();
      expect(w.c7.typeToString(actual)).toContain("PromiseLike");
    } else expect(w.c7.typeToString(actual)).toBe(expected);
    results.push(expected);
  });
  expect(results).toEqual(["number", "string", "{ lanIp: string | null; } | { lanIp: string | null; }"]);
});

test("alias declarations resolve into the same fixture", () => {
  const w = worldsByName.get("modules")!;
  const { nodes, native } = walkBoth(w, w.files.find(f => f.endsWith("main.ts"))!);
  const i = nodes.findIndex(n => sdk.isIdentifier(n) && n.text === "answer" && !sdk.isImportSpecifier(n.parent));
  expect(i).toBeGreaterThanOrEqual(0);
  const alias = w.c7.getAliasedSymbol(w.c7.getSymbolAtLocation(native[i]!)!);
  const expected = w.sdk.checker.getAliasedSymbol(w.sdk.checker.getSymbolAtLocation(nodes[i]!)!);
  expect(symbolName(alias)).toBe("answer");
  const file = alias.declarationHandles[0]!.resolve(w.p7.project)!.getSourceFile().fileName;
  expect(file).toMatch(/lib\.ts$/);
  expect(file).toBe(expected.declarations[0]!.resolve()!.getSourceFile().fileName);
});
