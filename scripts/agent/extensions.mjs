import { verifyExtension, version } from 'ts2lean';
import { copyFileSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { frameworkProof } from './framework-proof.mjs';

export const frameworkExtension = {
  apiVersion: 1,
  id: 'anseronui.framework',
  generate({ source, names }) {
    return {
      source,
      model: [
        'SDK protocol, scheduling, heap, layout, discovery, compiler and native ownership models',
        'Trusted production AST extraction, replay freshness checks and native source anchors',
      ],
      obligations: names.map(theorem => ({ theorem })),
    };
  },
};

export function applicationExtension(memory) {
  return {
    apiVersion: 1,
    id: memory ? 'anseronui.ownership' : 'anseronui.application',
    generate({ formal, locations }) {
      const modules = memory ? ['Resources', 'Ownership'] : ['Compiler', 'Business'];
      const body = modules.map(name =>
        readFileSync(join(formal, name + '.lean'), 'utf8').replace(/^import \w+\n/gm, ''));
      if (!memory) body.push('open Translation');
      body.push('set_option maxRecDepth 4096', 'set_option maxHeartbeats 4000000');
      const obligations = locations.map(({ id, meta, statement }) => {
        body.push('theorem ' + id + (meta.kind === 'tsx' ? ' {σ : Type} ' : ' ') + statement);
        return { theorem: id, origin: { file: meta.file, line: meta.line, column: 1 } };
      });
      return {
        source: body.join('\n'),
        model: [memory
          ? 'Ownership and resource traces extracted from typed calls and declared cleanup contracts'
          : 'TSX translation certificates and compatibility contracts extracted from the application AST'],
        obligations,
      };
    },
  };
}

// Only SDK-owned extensions are passed here. Never import code from an app's
// config or from a contract annotation.
export function extensionRunner({ result, app, dir, bin }) {
  return async (extension, input, file, log) => {
    const report = await verifyExtension(extension, input, { out: join(dir, 'extensions'), lean: bin });
    if (report.schema !== 'ts2lean.extension/1' || report.extension !== extension.id ||
        report.toolchain !== result.toolchain || !report.obligations.length)
      throw Error('Unexpected ts2lean extension report for ' + extension.id);
    (result.extensions ??= []).push({
      id: extension.id, apiVersion: extension.apiVersion, status: report.status,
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
  const report = await run(frameworkExtension, input, join(dir, 'Framework.lean'), join(dir, 'framework.log'));
  if (report.status !== 'verified' || report.obligations.length !== input.names.length ||
      !report.obligations.every((o, i) => o.theorem === input.names[i]))
    throw Error(report.diagnostic?.message ?? 'Framework proof failed. See framework.log');
  return { names: input.names, contracts: input.contracts };
}
