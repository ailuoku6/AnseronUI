// TypeScript 7 sessions for build tools and fixtures. Syntax-only sessions
// expose just the supplied files to tsgo, including for untrusted checkouts.
import { API } from "typescript/unstable/sync";
import * as ast from "typescript/unstable/ast";
import { dirname, resolve } from "node:path";
export * from "typescript/unstable/ast";
export * from "typescript/unstable/sync";
export const isClassLike = ast.isClassLikeDeclaration;
export const isFunctionLike = ast.isFunctionLikeDeclaration;
export const isPropertySignature = ast.isPropertySignatureDeclaration;
export const isParameter = ast.isParameterDeclaration;
export const isClassElement = n => !!n.parent && isClassLike(n.parent) && n.parent.members.includes(n);
export const forEachChild = (node, visit) => node.forEachChild(visit);
export function findAncestor(node, predicate) {
  for (let current = node; current; current = current.parent) if (predicate(current)) return current;
}
export function getCombinedModifierFlags(node) {
  return node.modifiers?.some(m => m.kind === ast.SyntaxKind.StaticKeyword) ? ast.ModifierFlags.Static : 0;
}

const pathOf = name => resolve(name).replaceAll("\\", "/");
export function openProject(names, options = {}, overlay = {}, isolated = false, configPath) {
  const files = names.map(pathOf);
  const config = pathOf(configPath ?? resolve(dirname(files[0]), "__scriptc_tools.json"));
  const data = new Map(Object.entries(overlay).map(([name, text]) => [pathOf(name), text]));
  if (!configPath) data.set(config, JSON.stringify({
    files, compilerOptions: { noEmit: true, types: [], ...options },
  }));
  const api = new API({ fs: {
    readFile: path => data.get(path) ?? (isolated ? null : undefined),
    fileExists: path => data.has(path) || (isolated ? false : undefined),
  } });
  try {
    const project = api.updateSnapshot({ openProjects: [config] }).getProject(config);
    if (!project) throw new Error("Cannot open TS7 project " + config);
    return { program: project.program, checker: project.checker, close: () => api.close() };
  } catch (error) { api.close(); throw error; }
}
export function sourceProject(name, text, options = {}) {
  const path = pathOf(name);
  const session = openProject([path], {
    noLib: true, allowJs: true, noResolve: true, jsx: "preserve", ...options,
  }, { [path]: text }, true);
  const source = session.program.getSourceFile(path);
  if (!source) { session.close(); throw new Error("Cannot parse " + path); }
  return { ...session, source };
}
export function parse(name, text) {
  const session = sourceProject(name, text);
  try { return session.source; } finally { session.close(); }
}
export function diagnostics(session, name) {
  const { program } = session;
  try {
    return [...program.getConfigFileParsingDiagnostics(), ...program.getProgramDiagnostics(),
      ...program.getGlobalDiagnostics(), ...program.getSyntacticDiagnostics(name),
      ...program.getSemanticDiagnostics(name)].map(d => d.text);
  } finally { session.close(); }
}
