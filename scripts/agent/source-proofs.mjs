import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import * as ts from 'typescript/unstable/ast';
import * as provider from 'ts2lean';
import { tagsOf } from './properties.mjs';
import { engine, writeProject } from './ts2lean.mjs';

const portable = path => path.replaceAll('\\', '/');
const digest = text => createHash('sha256').update(text).digest('hex');
export const certificateFeatures = provider.certificateFeatures ?? [];

// Keep the original source paths, imports and bindings. Never certify an
// adapter-generated copy or reinterpret a number parameter as a bigint.
export function sourcePlan(files, app, opts, result, error) {
  const checks = [];
  if (opts['target-object'] !== undefined) checks.push('heapReachability');
  if (opts['max-live'] !== undefined) checks.push('capacity');
  const required = result.contracts?.targets.filter(t => t.certify) ?? [];
  if (!opts.certify && !checks.length && !required.length) return;
  const inputs = [], tasks = [];
  const command = checks.length ? 'safety' : 'certify';
  const safety = checks.length ? {
    checks, targetObject: opts['target-object'],
    maxLive: opts['max-live'] === undefined ? undefined : Number(opts['max-live']),
  } : {};
  if (checks.length) result.coverage.resources.requested = safety;
  for (const f of files) {
    const file = portable(relative(app, f.fileName));
    const rules = required.filter(t => t.file === file);
    if (opts.file ? resolve(f.fileName) !== resolve(opts.file) : !rules.length) continue;
    inputs.push(f.fileName);
    for (const fn of f.statements) {
      if (!ts.isFunctionDeclaration(fn) || !fn.name || !fn.body) continue;
      const name = fn.name.text;
      const line = f.getLineAndCharacterOfPosition(fn.getStart()).line + 1;
      if (opts.ci && !rules.some(t => t.line === line && t.name === name)) continue;
      if (!checks.length && !tagsOf(fn, true).length) continue;
      for (const model of checks.length ? checks : ['business']) {
        const meta = { kind: checks.length ? 'resource' : 'certificate', model, file, name, line,
          engine, status: 'pending' };
        result.proofs.push(meta);
        tasks.push({meta, input:f.fileName});
      }
    }
  }
  if (!tasks.length) {
    error(opts.file ?? 'business.contracts.json', 1, 'No top-level functions selected for ' + command, 'EMPTY_PROOF');
    return;
  }
  return {command, inputs, tasks, safety, proofFile: opts.proofs, scoped: !!opts.ci,
    compose: opts.compose, induct: opts.induct, resources: opts.resource};
}

// ts2lean keys are relative to its project. Expose stable app-relative keys
// even though each generated tsconfig lives in a fresh proof directory.
function tactics(path, app, out) {
  if (!path) return;
  const scripts = JSON.parse(readFileSync(path, 'utf8'));
  if (!scripts || typeof scripts !== 'object' || Array.isArray(scripts)) throw Error('Expected a proof map');
  const mapped = new Map();
  for (const [key, body] of Object.entries(scripts)) {
    const parts = /^(.+)(#[^#]+#\d+)$/.exec(key);
    if (!parts) throw Error('Expected file#function#index: ' + key);
    const id = portable(relative(out, resolve(app, parts[1]))) + parts[2];
    if (mapped.has(id)) throw Error('Duplicate proof: ' + key);
    mapped.set(id, body);
  }
  const file = join(out, 'proofs.json');
  writeFileSync(file, JSON.stringify(Object.fromEntries(mapped)));
  return file;
}

export function validateCertificate(proof, snapshots) {
  const c = proof.certificate;
  const names = new Set(proof.theorems);
  const root = c?.functions?.at(-1);
  if (c?.schema !== 'ts2lean.certificate/1' || c.kernelChecked !== true || !names.has(c.semanticCore) ||
      !/^ts2lean\.F\d+\.TsCert\.compile_correct$/.test(c.semanticCore) ||
      !root || root.source.file !== proof.source.file || root.source.line !== proof.source.line ||
      proof.id !== root.key + ':business' || proof.dependencies?.length !== c.functions.length - 1 ||
      proof.dependencies.some((key, i) => key !== c.functions[i].key) ||
      !proof.claims.length || root.claims.length !== proof.claims.length ||
      !proof.leanModule || !statSync(proof.leanModule).size ||
      digest(readFileSync(proof.leanFile, 'utf8')) !== c.leanSha256)
    throw Error('Missing or inconsistent kernel certificate, Lean source or module');
  for (const fn of c.functions) {
    const source = fn.source.file;
    const snapshot = snapshots.get(portable(source));
    if (fn.translation !== fn.definition + '_translation' || !names.has(fn.translation) ||
        fn.claims.some((claim, i) => claim.theorem !== fn.definition + '_correct' + i || !names.has(claim.theorem)) ||
        (snapshot !== undefined && digest(snapshot) !== fn.sha256) ||
        digest(readFileSync(source, 'utf8').replace(/^\uFEFF/, '')) !== fn.sha256)
      throw Error('Stale source or incomplete translation proof: ' + fn.key);
  }
}

export async function verifySource(plan, {app, bin, dir, options, files, error}) {
  const {command, inputs, tasks, safety, proofFile, scoped} = plan;
  const out = join(dir, command);
  const project = join(out, 'tsconfig.json');
  const snapshots = new Map(files.map(f => [portable(f.fileName), f.text]));
  try {
    const {compose, induct, resources} = plan;
    for (const [enabled, feature] of [[compose,'composition'],[induct,'events'],[resources,'region']])
      if (enabled && !certificateFeatures.includes(feature))
        throw Error(engine + ' does not support ' + feature + ' certificates. Install a build with that feature.');
    mkdirSync(out, {recursive:true});
    writeProject(project, inputs, options);
    const report = await provider.verify({command, files:inputs, lean:bin, project, out, ...safety,
      compose, induct, resources,
      proofFile: tactics(proofFile, app, out)});
    const pending = new Set(report.proofs);
    for (const {meta, input} of tasks) {
      const p = [...pending].find(p => p.source.file === portable(input) && p.source.line === meta.line &&
        p.id.endsWith('#' + meta.name + ':' + meta.model));
      if (!p) throw Error('Missing ' + meta.model + ' proof for ' + meta.file + '#' + meta.name);
      pending.delete(p);
      const diagnostic = report.diagnostics.find(d => d.proofId === p.id) ?? report.diagnostics.find(d => !d.proofId);
      meta.ts2lean = {
        version:provider.version, command, id:p.id, status:p.status, artifacts:relative(app, report.artifacts),
        induction:p.induction,
        model:p.model, assumptions:p.assumptions, claims:p.claims, theorems:p.theorems, dependencies:p.dependencies,
        leanFile:p.leanFile && relative(app,p.leanFile), log:p.log && relative(app,p.log),
        leanModule:p.leanModule && relative(app,p.leanModule), certificate:p.certificate,
        witness:p.witness, violation:p.violation?.code, diagnostic:diagnostic?.code,
      };
      if (p.status === 'verified') {
        if (!p.theorems?.length) throw Error('No audited theorems for ' + p.id);
        if (command === 'certify') validateCertificate(p, snapshots);
        if (induct && Object.hasOwn(induct, meta.name) &&
            (!p.induction || !p.theorems.includes(p.certificate.functions.at(-1).definition + '_invariant')))
          throw Error('Missing checked event induction for ' + p.id);
        if (resources && !p.theorems.includes(p.certificate.functions.at(-1).definition + '_ownership'))
          throw Error('Missing checked ownership theorem for ' + p.id);
        meta.status = 'verified';
      } else {
        meta.status = p.status;
        error(meta.file, meta.line, meta.name + ': ' + (diagnostic?.message ?? p.status),
          p.status === 'unavailable' ? 'LEAN_UNAVAILABLE' : p.violation?.code ?? diagnostic?.code ?? 'LEAN_FAILED');
      }
    }
    // CI selects specific rules in mixed files. Unselected sibling functions
    // still go through normal property verification. Global errors always fail.
    const global = report.diagnostics.find(d => !d.proofId);
    if (global || (!scoped && (pending.size || (!report.ok && tasks.every(t => t.meta.status === 'verified')))))
      throw Error(global?.message ?? 'Unexpected additional ts2lean targets');
    if (compose && report.ok) {
      const c = report.composition;
      const claims = report.proofs.flatMap(p => p.certificate.functions.at(-1).claims.map(x => x.theorem));
      if (!c || c.theorem !== 'ts2lean.allContracts' || JSON.stringify(c.claims) !== JSON.stringify(claims) ||
          !statSync(c.leanModule).size || digest(readFileSync(c.leanFile)) !== c.leanSha256)
        throw Error('Missing or incomplete composed certificate');
      plan.composition = {...c, leanFile:relative(app,c.leanFile), leanModule:relative(app,c.leanModule),
        log:relative(app,c.log)};
    }
  } catch (e) {
    for (const {meta} of tasks) if (['pending', 'verified'].includes(meta.status)) meta.status = 'failed';
    error(tasks[0].meta.file, tasks[0].meta.line, engine + ': ' + e.message, 'SOURCE_PROOF_FAILED');
  }
}
