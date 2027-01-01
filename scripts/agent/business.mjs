import * as ts from 'typescript/unstable/ast';
import { existsSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { tagsOf } from './properties.mjs';
import { parseSource } from './syntax.mjs';

const manifest = 'business.contracts.json';
const key = ({file, name}) => JSON.stringify([file, name]);
const text = s => typeof s === 'string' && s.trim().length > 0;
const tags = node => tagsOf(node, true).map(t => ('@' + t.tagName.text + ' ' + (t.comment ?? '')).trim());
const supported = n => ts.isFunctionDeclaration(n) && !!n.name;
const posix = path => path.split(sep).join('/');

function returnsJSX(body) {
  function jsx(n) {
    while (n && ts.isParenthesizedExpression(n)) n = n.expression;
    return n && (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n) || ts.isJsxFragment(n));
  }
  if (!ts.isBlock(body)) return jsx(body);
  return body.statements.some(s => ts.isReturnStatement(s) && jsx(s.expression));
}

// Use the same program as prove. Never resolve a write target from manifest text.
export function inventory(files, app) {
  const entries = [];
  for (const f of files) {
    const file = posix(relative(app, f.fileName));
    function add(node, name) {
      if (!node.body) return;
      const start = node.getStart();
      const clauses = tags(node);
      const ui = !clauses.length && file.endsWith('.tsx') && /^[A-Z]/.test(name) && returnsJSX(node.body);
      entries.push({
        node, file, name, clauses, ui, line: f.getLineAndCharacterOfPosition(start).line + 1,
        signature: f.text.slice(start, node.body.getStart()).trim(),
      });
    }
    function members(owner, prefix) {
      for (const m of owner.members ?? owner.properties) {
        const name = prefix + '.' + m.name?.getText();
        if (ts.isMethodDeclaration(m)) add(m, name);
        if (m.initializer) binding(m.initializer, name);
      }
    }
    function binding(n, name) {
      while (ts.isParenthesizedExpression(n) || ts.isAsExpression(n) || ts.isSatisfiesExpression(n)) n = n.expression;
      if (ts.isArrowFunction(n) || ts.isFunctionExpression(n)) add(n, name);
      if (ts.isObjectLiteralExpression(n) || ts.isClassExpression(n)) members(n, name);
    }
    for (const s of f.statements) {
      if (ts.isFunctionDeclaration(s)) add(s, s.name?.text ?? 'default');
      if (ts.isClassDeclaration(s)) members(s, s.name?.text ?? 'default');
      if (ts.isVariableStatement(s)) for (const d of s.declarationList.declarations)
        if (d.initializer) binding(d.initializer, d.name.getText());
    }
  }
  return entries;
}

function ruleTags(rule) {
  return [
    ...(rule.requires ?? []).map(s => '@requires ' + s),
    ...(rule.ensures ?? []).map(s => '@prove result => ' + s),
    ...(rule.tags ?? []),
  ];
}

function validate(data) {
  if (data?.version !== 1 || !Number.isInteger(data.minimumCoverage) ||
      data.minimumCoverage < 1 || data.minimumCoverage > 100 ||
      !Array.isArray(data.rules) || !data.rules.length ||
      Object.keys(data).some(k => !['version','minimumCoverage','rules'].includes(k)))
    throw Error('Expected version 1, minimumCoverage (1..100) and nonempty rules');
  const ids = new Set(), targets = new Set();
  for (const r of data.rules) {
    if (!r || ![r.id, r.requirement, r.file, r.name, r.signature].every(text) ||
        (r.certify !== undefined && typeof r.certify !== 'boolean') ||
        Object.keys(r).some(k => !['id','requirement','file','name','signature','requires','ensures','tags','certify'].includes(k)))
      throw Error('Each rule needs an id, requirement, file, name and signature. Check for unknown fields.');
    if (ids.has(r.id) || targets.has(key(r))) throw Error('Duplicate id or target: ' + r.id);
    ids.add(r.id);
    targets.add(key(r));
    for (const field of ['requires','ensures','tags']) {
      if (!Object.hasOwn(r, field)) continue;
      if (!Array.isArray(r[field]) || r[field].some(s => !text(s) || s !== s.trim() ||
          /[\r\n\u2028\u2029]|\*\/|\/\*|\/\//.test(s) || s.slice(field === 'tags' ? 1 : 0).includes('@')))
        throw Error(r.id + ': expected single-line ' + field + ' without comments or embedded tags');
    }
    const clauses = ruleTags(r);
    if (!clauses.some(s => /^@(prove|invariant) .+/.test(s)) ||
        clauses.some(s => !/^@(?:pure|lemma|(?:prove|requires|domain|initial|length|unroll|invariant|modifies|decreases) .+)$/.test(s)))
      throw Error(r.id + ': supply ensures or an explicit @prove or @invariant and supported tags');
    // Catch obvious placeholders. General logical strength needs review against the requirement.
    for (const s of clauses) {
      const expr = s.replace(/^@(prove|invariant)\s+(?:[\w$]+\s*=>\s*)?/, '').replace(/[\s()]/g, '');
      if (/^(?:true|([\w$.]+)===\1)$/.test(expr))
        throw Error(r.id + ': trivial guarantee ' + s);
    }
  }
  return data;
}

function load(path) {
  return validate(JSON.parse(readFileSync(path, 'utf8')));
}

export function compareBaseline(previous, current) {
  validate(previous);
  validate(current);
  const changes = [];
  if (current.minimumCoverage < previous.minimumCoverage) changes.push('minimumCoverage');
  for (const rule of previous.rules) {
    const next = current.rules.find(r => r.id === rule.id);
    // Extra postconditions are safe. Never permit extra input restrictions.
    const {ensures = [], certify, ...fixed} = rule;
    const {ensures: guarantees = [], certify: required, ...candidate} = next ?? {};
    if ((certify && !required) || !isDeepStrictEqual(candidate, fixed) || !ensures.every(s => guarantees.includes(s)))
      changes.push(rule.id);
  }
  return changes;
}

function insert(app, edits) {
  const updates = [];
  for (const [f, items] of edits) {
    const path = realpathSync(f.fileName);
    if (!path.startsWith(realpathSync(app) + sep) || path !== resolve(f.fileName) || statSync(path).nlink !== 1 ||
        readFileSync(path, 'utf8') !== f.text) throw Error('Unsafe or stale file: ' + f.fileName);
    const eol = f.text.includes('\r\n') ? '\r\n' : '\n';
    let source = f.text;
    for (const {node, expected} of items.sort((a,b) => b.node.getStart() - a.node.getStart())) {
      const at = node.getStart();
      const comment = ['/**', ...expected.map(s => ' * ' + s), ' */', ''].join(eol);
      source = source.slice(0, at) + comment + source.slice(at);
    }
    const parsed = parseSource(path, source);
    const after = inventory([parsed.file], app);
    if (parsed.diagnostics.length || items.some(item =>
      !after.some(n => n.name === item.name && isDeepStrictEqual(n.clauses, item.expected))))
      throw Error('Generated JSDoc did not round-trip: ' + path);
    updates.push({path, source});
  }
  for (const {path, source} of updates) writeFileSync(path, source);
  return updates.map(u => posix(relative(app, u.path)));
}

export function reviewBusiness(files, app, opts, result) {
  const entries = inventory(files, app);
  const path = join(app, manifest);
  const candidates = entries.filter(x => !x.ui);
  const issue = (code, message, entry) => {
    result.ok = false;
    result.diagnostics.push({stage: 'contracts', severity: 'error', code, message,
      file: entry?.file ?? manifest, line: entry?.line ?? 1, column: 1});
  };
  result.stages.push('contracts');
  const review = result.contracts = {
    manifest, mode: opts.draft ? 'draft' : opts['write-contracts'] ? 'write' : 'ci',
    ui: entries.filter(e => e.ui).map(({file,name}) => ({file,name})),
    targets: [], baselineChecked: false,
  };
  try {
    const data = opts.draft && !existsSync(path) ? {version:1, minimumCoverage:100, rules:[]} : load(path);
    const rules = new Map(data.rules.map(r => [key(r), r]));
    if (opts.draft) {
      review.draft = {...data, rules: [...data.rules]};
      for (const e of candidates) if (!rules.has(key(e))) {
        const {file, name, signature, clauses} = e;
        if (!supported(e.node)) issue('CONTRACT_DECLARATION', 'Extract ' + name + ' into a named top-level function', e);
        else review.draft.rules.push({id: file + '#' + name, requirement: '', file, name, signature,
          ...(clauses.length ? {tags: clauses} : {requires: [], ensures: []})});
      }
      return;
    }
    if (opts.baseline) {
      const changes = compareBaseline(load(resolve(opts.baseline)), data);
      if (changes.length) issue('CONTRACT_BASELINE_CHANGED', 'Review changes to protected rules: ' + changes.join(', '));
      review.baselineChecked = true;
    }
    review.minimumCoverage = data.minimumCoverage;
    const edits = new Map();
    for (const r of data.rules) {
      const matches = entries.filter(e => key(e) === key(r));
      if (matches.length !== 1) issue('CONTRACT_TARGET', r.id + ': target missing or ambiguous');
      else matches[0].ui = false;
    }
    review.ui = entries.filter(e => e.ui).map(({file,name}) => ({file,name}));
    for (const e of entries.filter(x => !x.ui)) {
      const {file, name, line, node, clauses} = e;
      const rule = rules.get(key(e));
      const target = {file, name, line, id: rule?.id, requirement: rule?.requirement, status: 'uncovered'};
      if (rule?.certify) target.certify = true;
      review.targets.push(target);
      if (!rule) {
        if (clauses.length || data.minimumCoverage === 100)
          issue('CONTRACT_MISSING', name + ': add a reviewed rule using --draft', e);
        continue;
      }
      const expected = ruleTags(rule);
      if (!supported(node) || e.signature !== rule.signature)
        issue('CONTRACT_SIGNATURE', rule.id + ': expected ' + rule.signature, e);
      else if (isDeepStrictEqual(expected, clauses)) target.status = 'matched';
      else if (opts['write-contracts'] && !clauses.length && !ts.getJSDocTags(node).length &&
               !node.getFullText().slice(0, node.getStart() - node.pos).includes('/**')) {
        const f = node.getSourceFile();
        if (!edits.has(f)) edits.set(f, []);
        edits.get(f).push({...e, expected});
        target.status = 'generated';
      } else {
        target.expected = expected;
        target.actual = clauses;
        issue('CONTRACT_DRIFT', rule.id + ': check JSDoc against the requirement. Use --write-contracts for an unannotated function.', e);
      }
    }
    if (opts['write-contracts'] && result.ok) review.written = insert(app, edits);
  } catch (err) {
    issue('CONTRACT_INVALID', err.message);
  }
}

// Count only a verified property linked to the exact reviewed declaration.
// TSX certificates, annotations alone, and raw emitted obligations earn no credit.
export function finishBusiness(result) {
  const review = result.contracts;
  if (!review) return;
  const {targets, minimumCoverage} = review;
  for (const target of targets) {
    if (target.status !== 'matched') continue;
    const proofs = result.proofs.filter(p => p.kind === 'property' && posix(p.file) === target.file &&
      p.name === target.name && p.line === target.line);
    const proof = proofs.length === 1 ? proofs[0] : undefined;
    target.status = proof?.status ?? 'missing';
    if (target.certify) {
      const certificates = result.proofs.filter(p => p.kind === 'certificate' && posix(p.file) === target.file &&
        p.name === target.name && p.line === target.line);
      target.certificate = certificates.length === 1 ? certificates[0].status : 'missing';
      if (target.status === 'verified' && target.certificate !== 'verified') target.status = 'uncertified';
    }
    if (target.status === 'verified') continue;
    result.ok = false;
    result.diagnostics.push({stage:'contracts', severity:'error', code:'CONTRACT_UNVERIFIED',
      file:target.file, line:target.line, column:1, message:target.id + ': ' + target.status,
      witness:proof?.ts2lean?.witness, suggestion:'Check the counterexample and fix the implementation. Keep the reviewed contract.'});
  }
  const total = targets.length;
  const verified = targets.filter(e => e.status === 'verified').length;
  const passed = total > 0 && verified * 100 >= minimumCoverage * total;
  result.coverage.business.contracts = {
    total, verified, minimumCoverage, percent: total ? Math.floor(verified * 10000 / total) / 100 : 0,
    passed: passed && !result.diagnostics.some(d => d.stage === 'contracts' && d.severity === 'error'),
  };
  if (!passed) {
    result.ok = false;
    result.diagnostics.push({stage:'contracts', severity:'error', code:'CONTRACT_COVERAGE',
      file:manifest, line:1, column:1, message:verified + '/' + total + ' verified, need ' + minimumCoverage + '%'});
  }
}
