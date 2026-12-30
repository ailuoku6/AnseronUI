import { createHash } from 'node:crypto';
import { defineRules, verifyModelRules, version } from 'ts2lean';
import { copyFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { frameworkProof } from './framework-proof.mjs';

// The manifest is independent of the generated theorem list. A model update
// needs review even if all theorem names and counts happen to stay the same.
const frameworkDigest = '519e00f9bc38bb10b39e9df09274625b866d3d728386cb88bbbb00b835145582';

export function modelBatch(id, input) {
  const define = rules => defineRules({mode:'model', apiVersion:1, id, rules});
  if (id === 'anseronui.framework') {
    const inventory = createHash('sha256').update(JSON.stringify(input.names)).digest('hex');
    if (inventory !== '0565faff8950916920226162c35b491c13776a386fac0b6c5f62430adcc501e3')
      throw Error('Review framework theorem inventory changes before upgrading the model');
    return {
      set: define([{kind:'library', id:'framework', sha256:frameworkDigest, theorems:input.names}]),
      library: {source:input.source, model:[
        'Trusted SDK domain library, replay freshness and native anchors. No native control flow proof.',
      ]},
    };
  }
  const kind = id === 'anseronui.application' ? 'tsx' : id === 'anseronui.ownership' ? 'resource' : null;
  if (!kind || !input.locations?.every(x => x.meta.kind === kind))
    throw Error('Unexpected rule input for '+id);
  const rules = input.locations.map(({id,meta, pair}) => {
    const origin = {file:meta.file, line:meta.line, column:1};
    if (meta.kind === 'tsx') return {kind:'lowering', id, origin, source:pair.source, target:pair.target};
    if (meta.paths) return {kind:'paths', id, origin, violation:meta.witness?.index,
      paths:meta.paths.map(p => p.events.map(({op,id,instruction,transfer,factory,service}) =>
        ({op,id,source:instruction,transfer,factory,service})))};
    if (meta.model === 'cache') return {kind:'capacity', id, origin, limit:meta.cap,
      guarded:meta.writes.every(x=>x.bounded)};
    if (meta.model === 'capture') return {kind:'reachability', id, origin, edges:meta.after ?? meta.edges,
      target:meta.target, reachable:!meta.after};
    if (meta.failure) return {id,origin,...meta.failure};
    if (meta.model === 'recurring') return {kind:'lifecycle',id,origin,strategy:'recurring',
      actions:[['fire','put']],cleanup:['drop']};
    if (!['ref','collection'].includes(meta.model)) throw Error('Missing model for '+id);
    const slot = meta.model === 'ref';
    return {kind:'lifecycle', id, origin, strategy:slot?'slot':'collection',
      actions:meta.actions,cleanup:[slot?'drop':'drain'],fenced:meta.fenced};
  });
  return {set:define(rules)};
}

// Only SDK-owned extensions are passed here. Never import code from an app's
// config or from a contract annotation.
export function extensionRunner({ result, app, dir, bin }) {
  return async (id, input, file, log) => {
    const batch = modelBatch(id, input);
    const report = await verifyModelRules(batch.set, {
      out: join(dir, 'extensions'), lean: bin, library: batch.library,
    });
    if (report.status === 'verified') {
      const expected = (input.locations ?? []).filter(x => x.meta.witness).map(x => x.id);
      if (!report.rules || JSON.stringify(expected) !== JSON.stringify(report.rules.violations) ||
          report.rules.ok !== (expected.length === 0)) throw Error('Model verdict mismatch for '+id);
    }
    if (report.schema !== 'ts2lean.extension/1' || report.extension !== id ||
        report.toolchain !== result.toolchain || !report.obligations.length)
      throw Error('Unexpected ts2lean extension report for ' + id);
    (result.extensions ??= []).push({
      id, apiVersion: batch.set.apiVersion, status: report.status,
      backend: 'defineRules', rules: report.rules,
      provider: 'ts2lean', providerVersion: version, theorems: report.obligations.length,
      artifacts: relative(app, report.artifacts), diagnostic: report.diagnostic?.code,
    });
    // Preserve the existing artifact paths and source-level diagnostics.
    copyFileSync(report.leanFile, file);
    if (report.log) copyFileSync(report.log, log);
    return report;
  };
}

export async function verifyFramework(sdk, dir, run) {
  const input = frameworkProof(sdk);
  const report = await run('anseronui.framework', input, join(dir, 'Framework.lean'), join(dir, 'framework.log'));
  if (report.status !== 'verified' || report.obligations.length !== input.names.length ||
      !report.obligations.every((o, i) => o.theorem === input.names[i]))
    throw Error(report.diagnostic?.message ?? 'Framework proof failed. See framework.log');
  return { names: input.names, contracts: input.contracts };
}
