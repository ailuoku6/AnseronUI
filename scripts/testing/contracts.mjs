import { readFileSync, existsSync, writeFileSync, mkdirSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { contracts } from '../agent/contracts.mjs';

export const platforms = ['web', 'ios', 'macos', 'android', 'harmony'];
const ids = Object.values(contracts).map((c) => c.id);
const version = createHash('sha256')
  .update(JSON.stringify(contracts))
  .update(readFileSync('examples/components/contracts.tsx'))
  .digest('hex');
export function source(platform) {
  const hash = createHash('sha256');
  const files = execFileSync(
    'git',
    [
      'ls-files',
      '--cached',
      '--others',
      '--exclude-standard',
      '-z',
      'packages',
      'examples',
      'anseronui.config.json',
      'scripts/agent/contracts.mjs',
      'scripts/testing/contracts.mjs',
      'scripts/test-suite.mjs',
      'scripts/test-' + platform + '.mjs',
      'scripts/test-harmony-demo.mjs',
      'scripts/test-web-extensions.mjs',
    ],
    { maxBuffer: 8e6 },
  )
    .toString()
    .split('\0');
  for (const file of files.sort()) {
    const owner = file.match(
      /^(?:packages\/render-|examples\/native\/|scripts\/test-)(web|ios|macos|android|harmony)\b/,
    )?.[1];
    if (owner && owner !== platform) continue;
    if (/\.(ts|tsx|java|kt|swift|ets|cpp|h|c|mjs|json5?|plist|xml|mp4|png)$/.test(file) && existsSync(file))
      hash.update(file).update(readFileSync(file));
  }
  return hash.digest('hex');
}
export function evidence(report) {
  const logs = report.steps
    .filter((s) => s.log)
    .map((s) => readFileSync(s.log, 'utf8'))
    .join('\n');
  const observed = Array.from(logs.matchAll(/AnseronUIContract:([a-z]+\.[a-z]+)/g), (m) => m[1]);
  const current = source(report.suite);
  const stable = current === report.contractSource;
  const missing = /acceptance blocked/.test(logs)
    ? 'blocked'
    : /Connect one Android|Install an iOS simulator|No connected|No Harmony|No device|Missing.*SDK/.test(logs)
      ? 'unavailable'
      : report.status === 'failed'
        ? 'failed'
        : 'not-run';
  return {
    source: current,
    version,
    cases: ids.map((id) => ({
      id,
      status: !stable ? 'blocked' : observed.filter((x) => x === id).length === 1 ? 'passed' : missing,
    })),
  };
}
export function matrix(reports, hash) {
  return platforms.flatMap((platform) => {
    const r = reports[platform],
      c = r?.contracts;
    const digest = typeof hash === 'function' ? hash(platform) : hash;
    return ids.map((id) => {
      const rows = c?.cases?.filter((row) => row.id === id) ?? [];
      const state =
        c?.version === version && c.source === digest && r.suite === platform && rows.length === 1
          ? rows[0].status
          : 'not-run';
      return { platform, id, status: state === 'passed' && r.status !== 'passed' ? 'blocked' : state };
    });
  });
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({
    options: {
      platform: { type: 'string' },
      all: { type: 'boolean' },
      strict: { type: 'boolean' },
      report: { type: 'boolean' },
    },
  });
  const selected = values.platform ? [values.platform] : platforms;
  if (!selected.every((p) => platforms.includes(p))) throw Error('Unknown platform');
  if (!values.report)
    for (const p of selected) {
      const run = spawnSync('npm', ['run', 'test:ci', '--', p], { stdio: 'inherit' });
      if (run.status !== 0) process.exitCode = 1;
    }
  const reports = {};
  for (const p of platforms) {
    const file = '.verification/tests/' + p + '/results.json';
    if (existsSync(file)) reports[p] = JSON.parse(readFileSync(file, 'utf8'));
  }
  const cases = matrix(reports, source);
  mkdirSync('.verification/contracts', { recursive: true });
  writeFileSync('.verification/contracts/report.json', JSON.stringify({ version, cases }, null, 2));
  console.table(
    platforms.map((platform) => ({
      platform,
      ...Object.fromEntries(cases.filter((c) => c.platform === platform).map((c) => [c.id, c.status])),
    })),
  );
  if (
    cases.some(
      (c) => c.status !== 'passed' && (values.strict || (!values.report && selected.includes(c.platform))),
    )
  )
    process.exitCode = 1;
}
