import { SignatureKind, SymbolFlags, TypeFlags } from 'typescript/unstable/sync';
import * as ts from 'typescript/unstable/ast';
import { readFileSync, existsSync, globSync } from 'node:fs';
import { dirname, resolve, relative, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { lowerTSX, createCompileProgram } from '../../packages/ui-compiler/src/index.ts';
import { contracts } from './contracts.mjs';

const sdk = resolve(fileURLToPath(new URL('../../', import.meta.url)));
const ui = join(sdk, 'packages/ui/src/index.ts');
const targets = ['ios', 'android', 'web', 'macos', 'harmony'];
const settings = {
  module: 'esnext', moduleResolution: 'bundler', jsx: 'react-jsx', jsxImportSource: '@anseronui/ui', strict: true,
};
const usage = (message) => {
  throw Object.assign(new Error(message), { usage: true });
};
async function describe(name, target) {
  const program = createCompileProgram([ui], settings);
  try { return await describeProgram(program, name, target); } finally { program.dispose(); }
}
async function describeProgram(program, name, target) {
  const checker = program.getTypeChecker();
  const file = program.getSourceFile(ui);
  const symbols = checker.getExportsOfModule(checker.getSymbolAtLocation(file));
  const exports = symbols.map((s) => s.name).sort();
  const version = JSON.parse(readFileSync(join(sdk, 'package.json'))).version;
  const base = { ok: true, schemaVersion: 1, version };
  if (!name) return { ...base, exports, components: Object.keys(contracts) };
  let s = symbols.find((s) => s.name === name);
  if (!s) usage('Unknown API ' + name);
  if (s.flags & SymbolFlags.Alias) s = checker.getAliasedSymbol(s);
  const value = checker.getTypeOfSymbolAtLocation(s, file);
  const signature = checker.getSignaturesOfType(value, SignatureKind.Call)[0];
  const props = signature?.getParameters()[0];
  const type = props ? checker.getTypeOfSymbolAtLocation(props, file) : checker.getDeclaredTypeOfSymbol(s);
  const docs = (x) => x.getDocumentationComment(checker);
  function fields(t, depth) {
    return checker.getPropertiesOfType(t).map((p) => {
      const v = checker.getTypeOfSymbolAtLocation(p, file);
      return {
        name: p.name,
        required: !(p.flags & SymbolFlags.Optional),
        type: checker.typeToString(v, file, 1),
        docs: docs(p),
        ...(depth && !checker.getSignaturesOfType(v, SignatureKind.Call).length && v.flags & TypeFlags.Object
          ? { members: fields(v, 0) }
          : {}),
      };
    });
  }
  const owner =
    name === 'NativeServices' ? 'docs/guides/services/native-services.md' : 'docs/reference/components.md';
  const spec = contracts[name];
  let evidence = [];
  // Published SDKs intentionally contain no local verification artifacts.
  if (
    spec &&
    resolve(process.cwd()) === sdk &&
    existsSync(join(sdk, 'scripts/testing/contracts.mjs')) &&
    existsSync(join(sdk, '.git'))
  ) {
    const { matrix, source } = await import('../testing/contracts.mjs');
    const reports = {};
    for (const platform of targets) {
      const path = join(sdk, '.verification/tests', platform, 'results.json');
      if (existsSync(path)) reports[platform] = JSON.parse(readFileSync(path, 'utf8'));
    }
    evidence = matrix(reports, (p) => (reports[p]?.contracts ? source(p) : ''));
  }
  const notes = {
    TextInput: 'Use a controlled value. Apply onChangeText or the value is restored.',
    VirtualList: 'Use stable keys. Keep durable row state outside virtualized rows.',
    Canvas: 'Set a size. Record a whole picture with onDraw or use drawCanvas with a node ref.',
    useAnimationFrame: 'Timestamps and deltas are milliseconds. Return the draw promise to limit outstanding frames.',
    DateTimePicker: 'Use local yyyy-MM-dd HH:mm. Programmatic updates do not emit onChange.',
    NativeComponent: 'Register a host implementation on every target. Use JSON props.',
    Button: 'Disabled buttons suppress clicks.',
    ScrollView: 'Only vertical scrolling is supported.',
    useState: 'Call at the top level before conditional returns.',
    useEffect: 'Release resources in the cleanup callback.',
    Style: 'Use platform-specific fallbacks for glass effects.',
  };
  return {
    ...base,
    name,
    docs: docs(s),
    signature: signature
      ? checker.typeToString(value, file, 1)
      : s.declarations[0].resolve().getText(),
    properties: fields(type, name === 'NativeServices' ? 1 : 0),
    contract: spec,
    platforms: (target ? [target] : targets).map((platform) => ({
      platform,
      declared: spec ? 'supported' : 'see API documentation',
      verification:
        evidence.find((row) => row.id === spec?.id && row.platform === platform)?.status ?? 'not-run',
    })),
    reference: owner,
    notes: notes[name],
    relatedDiagnostics: name.startsWith('use')
      ? ['HOOK_NOT_TOP_LEVEL', 'HOOK_AFTER_EARLY_RETURN']
      : spec
        ? ['DYNAMIC_SPREAD', 'DYNAMIC_PROP', 'DYNAMIC_TAG']
        : [],
  };
}

function semantic(file, checker, report, target) {
  const globals = {
    window: 'Use a host service.',
    document: 'Use a component ref.',
    fetch: 'Use useServices().http.',
    setInterval: 'Use useTimers().',
    eval: 'Use explicit branches.',
    Function: 'Use a static function.',
    process: 'Pass configuration as data.',
  };
  const walk = (node) => {
    if (
      ts.isIdentifier(node) &&
      Object.hasOwn(globals, node.text) &&
      !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node)
    ) {
      const d = checker.getSymbolAtLocation(node)?.declarations;
      if (
        !d ||
        d.every(
          (x) =>
            x.resolve()?.getSourceFile().isDeclarationFile &&
            /lib\..*\.d\.ts|@types\/node/.test(x.path),
        )
      )
        report(node, 'UNSUPPORTED_GLOBAL', node.text, globals[node.text]);
    }
    if (
      ts.isImportDeclaration(node) &&
      ts.isStringLiteral(node.moduleSpecifier) &&
      /^node:/.test(node.moduleSpecifier.text) &&
      !node.importClause?.isTypeOnly
    )
      report(
        node,
        'NODE_IMPORT',
        'Node modules cannot run in shared Core',
        'Move this code into a native extension.',
      );
    if (ts.isFunctionLikeDeclaration(node) && node.asteriskToken)
      report(node, 'GENERATOR', 'Generator functions are unsupported', 'Use an explicit loop.');
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const signature = checker.getResolvedSignature(node)?.declaration?.resolve();
      const frameworkCall = signature?.getSourceFile().fileName.includes('/ui/src/');
      if (
        callee.kind === ts.SyntaxKind.ImportKeyword &&
        (!node.arguments.length || !ts.isStringLiteral(node.arguments[0]) && !ts.isNoSubstitutionTemplateLiteral(node.arguments[0]))
      )
        report(node, 'DYNAMIC_IMPORT', 'Computed import path', 'Use a static import.');
      if (
        ts.isPropertyAccessExpression(callee) &&
        callee.name.text === 'invoke' &&
        node.arguments[2] &&
        frameworkCall
      ) {
        const check = (n) => {
          if (
            ts.isFunctionLikeDeclaration(n) ||
            ts.isBigIntLiteral(n) ||
            checker.getSignaturesOfType(checker.getTypeAtLocation(n), SignatureKind.Call).length
          )
            report(n, 'MODULE_JSON', 'Non-JSON argument', 'Pass JSON data. Return events separately.');
          else if (ts.isObjectLiteralExpression(n)) for (const p of n.properties) check(p.initializer ?? p);
          else if (ts.isArrayLiteralExpression(n)) n.elements.forEach(check);
        };
        check(node.arguments[2]);
      }
      if (
        frameworkCall &&
        signature.name?.getText() === 'useEffect' &&
        node.arguments[0] &&
        ts.isArrowFunction(node.arguments[0])
      ) {
        const body = node.arguments[0].body;
        if (
          ts.isBlock(body) &&
          !body.statements.some(ts.isReturnStatement) &&
          body.statements.some(
            (x) => ts.isExpressionStatement(x) && /\.subscribe\(|\.setTimeout\(/.test(x.getText()),
          )
        )
          report(
            node,
            'CHECK_CLEANUP',
            'Effect starts work without an explicit cleanup',
            'Check whether to unsubscribe or cancel on cleanup.',
            'warning',
          );
      }
    }
    if (
      ts.isPropertyAssignment(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === 'glassEffect' &&
      checker.getContextualType(node.parent) &&
      checker.getPropertyOfType(checker.getContextualType(node.parent), 'glassEffect')
        ?.declarations.some((d) => d.path.includes('/ui/src/')) &&
      target &&
      !['ios', 'macos'].includes(target)
    )
      report(
        node,
        'PLATFORM_STYLE',
        'Glass effect requires Apple platforms',
        'Provide a fallback style.',
        'warning',
      );
    if (
      ts.isJsxText(node) &&
      node.getText().trim() &&
      ts.isJsxElement(node.parent) &&
      ['View', 'ScrollView'].includes(node.parent.openingElement.tagName.getText())
    )
      report(node, 'RAW_TEXT_OUTSIDE_TEXT', 'Raw text under a container', 'Wrap text in <Text>.');
    node.forEachChild(walk);
  };
  walk(file);
}

export async function execute(command, arg, opts, { config, configPath }) {
  if (opts.affected && command !== 'verify') usage('--affected requires verify');
  if (opts.file && !['check', 'prove'].includes(command)) usage('--file requires check or prove');
  if (opts.target && !['check', 'describe'].includes(command)) usage('--target requires check or describe');
  if (opts.target && !targets.includes(opts.target)) usage('Invalid platform ' + opts.target);
  if (opts.page && command === 'describe') usage('--page requires check, prove, simulate or verify');
  if (arg && ['check', 'prove'].includes(command)) usage('Use --file or --page');
  if (command === 'describe') return describe(arg, opts.target);
  const app = dirname(configPath),
    root = config.schemaVersion === 2 ? app : sdk;
  const pages = config.pages.map((p) => ({
    ...p,
    name: p.name ?? p.source.split('/').at(-2),
    path: existsSync(resolve(root, p.source)) ? resolve(root, p.source) : resolve(app, p.source),
  }));
  if (opts.page && !pages.some((p) => p.name === opts.page)) usage('Unknown page ' + opts.page);
  if (opts.file && opts.page) usage('Choose --page or --file');
  if (!['check', 'prove'].includes(command))
    return (await import('./simulate.mjs')).run({ command, app, pages, arg, opts, sdk });
  const selected = pages.filter((p) => !opts.page || p.name === opts.page);
  const roots = opts.file ? [resolve(opts.file)] : selected.map((p) => p.path);
  if (roots.some((p) => !existsSync(p))) usage('Missing source file');
  const configFile = join(app, 'tsconfig.json');
  const options = { ...settings, baseUrl: app, paths: {}, extends: existsSync(configFile) ? configFile : undefined };
  for (const prefix of ['anseronui/ui', '@anseronui/ui']) {
    options.paths[prefix] = [ui];
    options.paths[prefix + '/*'] = [join(sdk, 'packages/ui/src/*')];
  }
  const businessMode = opts.ci || opts.draft || opts['write-contracts'];
  if (businessMode && existsSync(join(app,'src')))
    roots.push(...globSync('**/*.{tsx,ts}', {cwd:join(app,'src'), exclude:['**/node_modules/**']})
      .map(file => join(app,'src',file)));
  if (!opts.page && !opts.file)
    for (const dir of config.sourceDirs ?? [])
      roots.push(...globSync('**/*.{tsx,ts}', {
        cwd: resolve(root, dir),
        exclude: ['**/node_modules/**', ...(root === sdk && app === sdk ? ['**/main.ts', '**/vite.config.ts'] : [])],
      }).map(file => resolve(root, dir, file)));
  const diagnostics = [];
  const local = (f) =>
    !f.isDeclarationFile &&
    !f.fileName.includes('/node_modules/') &&
    !f.fileName.startsWith(join(sdk, 'packages') + '/');
  const add = (f, pos, code, message, suggestion, stage = 'framework', severity = 'error') => {
    const { line, character } = f?.getLineAndCharacterOfPosition(pos) ?? { line: 0, character: 0 };
    diagnostics.push({
      code,
      message,
      suggestion,
      stage,
      severity,
      file: f?.fileName ?? configPath,
      line: line + 1,
      column: character + 1,
      facts: [],
      docs: 'docs/reference/typescript.md',
    });
  };
  const program = createCompileProgram([...new Set(roots)], options);
  try {
    const checker = program.getTypeChecker();
    const native = program.project.program;
    for (const d of [...native.getConfigFileParsingDiagnostics(), ...native.getProgramDiagnostics(),
      ...native.getGlobalDiagnostics(), ...native.getSyntacticDiagnostics(), ...native.getSemanticDiagnostics()]) {
      const f = d.fileName && program.getSourceFile(d.fileName);
      if (!f || local(f)) add(f, d.pos ?? 0, 'TS' + d.code, d.text, 'Check the declared type and imports.', 'typescript');
    }
    for (const f of program.getSourceFiles().filter(local)) {
      const report = (n, ...args) => add(f, n.getStart(f), ...args.slice(0, 3), 'framework', args[3]);
      semantic(f, checker, report, opts.target);
      if (f.fileName.endsWith('.tsx'))
        diagnostics.push(...lowerTSX(f.text, f.fileName, { program, optimize: false }).diagnostics);
      const exports = checker.getSymbolAtLocation(f);
      for (const p of pages.filter((p) => p.path === f.fileName)) {
        const entry = exports && checker.getExportsOfModule(exports).find((x) => x.name === p.export);
        if (!entry || !checker.getPropertyOfType(checker.getTypeOfSymbolAtLocation(entry, f), 'component'))
          add(
            f,
            0,
            'INVALID_PAGE_EXPORT',
            p.export + ' must export a page',
            'Export the result of definePage().',
          );
        if (pages.some((q) => q !== p && p.name === q.name))
          add(f, 0, 'DUPLICATE_PAGE', p.name, 'Use a unique page name.');
      }
      for (const st of f.statements)
        if (ts.isVariableStatement(st) && st.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword))
          for (const d of st.declarationList.declarations)
            if (
              d.initializer &&
              ts.isCallExpression(d.initializer) &&
              d.initializer.expression.getText() === 'definePage' &&
              !pages.some((p) => p.path === f.fileName && p.export === d.name.getText())
            )
              report(
                d,
                'UNREGISTERED_PAGE',
                d.name.getText(),
                'Register this export in anseronui.config.json.',
                'warning',
              );
    }
    const result = {
      ok: !diagnostics.some((d) => d.severity === 'error'),
      stages: ['config', 'typescript', 'tsx', 'framework'],
      target: opts.target ?? 'shared',
      files: program
        .getSourceFiles()
        .filter(local)
        .map((f) => relative(app, f.fileName)),
      diagnostics,
    };
    if (command !== 'prove' || !result.ok) return result;
    const files = program.getSourceFiles().filter(local);
    if (businessMode) {
      const {reviewBusiness} = await import('./business.mjs');
      reviewBusiness(files, app, opts, result);
      if (!opts.ci || !result.contracts.minimumCoverage) return result;
    }
    return await (await import('./prove.mjs')).prove(
      result,
      program,
      files,
      sdk,
      app,
      opts.framework,
      opts.memory,
      opts.strict,
      options,
    );
  } finally { program.dispose(); }
}
