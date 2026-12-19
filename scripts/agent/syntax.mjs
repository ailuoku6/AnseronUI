import { API } from 'typescript/unstable/sync';
import { resolve } from 'node:path';

// Syntax-only callers (including the packaged proof runner) have no project
// or loader. Keep the input isolated, and release tsgo before returning the AST.
export function parseSource(name, source) {
  const path = resolve(name).replaceAll('\\', '/');
  const config = resolve('__syntax.json').replaceAll('\\', '/');
  const files = new Map([[path, source], [config, JSON.stringify({
    files: [path], compilerOptions: { noLib: true, noResolve: true, allowJs: true, types: [], jsx: 'preserve' },
  })]]);
  const api = new API({ fs: { readFile: f => files.get(f) ?? null, fileExists: f => files.has(f) } });
  try {
    const project = api.updateSnapshot({ openProjects: [config] }).getProject(config);
    const file = project?.program.getSourceFile(path);
    if (!file) throw new Error('TS7 failed to parse ' + name);
    const diagnostics = project.program.getSyntacticDiagnostics(path);
    return { file, diagnostics };
  } finally { api.close(); }
}

// forEachChild leaves out punctuation, e.g. the two separators in for(;;).
// Preserve those tokens as well as AST children for the translation certificate.
export function syntaxChildren(node) {
  const file = node.getSourceFile();
  const result = [];
  let cursor = node.getStart(file);
  function tokens(end) {
    if (cursor >= end) return;
    const text = file.text.slice(cursor, end).replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g, '').replace(/\s/g, '');
    if (text) result.push(text);
  }
  node.forEachChild(child => {
    tokens(child.getStart(file));
    result.push(child);
    cursor = child.end;
  });
  if (result.length) tokens(node.end);
  return result;
}
