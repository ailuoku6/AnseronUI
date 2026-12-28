import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

export function measure({ patchLayoutMs }) {
  assert.ok(Array.isArray(patchLayoutMs) && patchLayoutMs.length === 64 &&
    patchLayoutMs.every(v => Number.isFinite(v) && v > 0), 'Expected 64 positive PatchProps and layout samples');
  const sorted = [...patchLayoutMs].sort((a, b) => a - b);
  const percentile = p => sorted[Math.ceil(p * sorted.length) - 1];
  return { samples: sorted.length, p50Ms: percentile(.5), p95Ms: percentile(.95) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [source, destination] = process.argv.slice(2);
  const { patchLayoutMs } = JSON.parse(readFileSync(source, 'utf8'));
  const stats = measure({ patchLayoutMs });
  const message = 'Guest PatchProps and layout ' + JSON.stringify(stats);
  console.log('::notice::' + message);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, message + '\n');
  writeFileSync(destination, JSON.stringify({ commit: process.env.GITHUB_SHA, ...stats, patchLayoutMs }, null, 2));
}
