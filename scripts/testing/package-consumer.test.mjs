import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, delimiter } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { checkCandidate, consumerEnv, lockedProvider } from './package-consumer.mjs';

test('a consumer cannot inherit loaders, CLI paths or npm dry-run from the checkout', () => {
  const env = consumerEnv({
    PATH: ['/tmp/checkout/node_modules/.bin', '/usr/bin'].join(delimiter),
    NODE_PATH: '/tmp/checkout/node_modules', NODE_OPTIONS: '--import=tsx',
    npm_config_dry_run: 'true', npm_config_ignore_scripts: 'true', INIT_CWD: '/tmp/checkout',
  });
  assert.equal(env.PATH, '/usr/bin');
  for (const key of ['NODE_PATH', 'NODE_OPTIONS', 'npm_config_dry_run', 'npm_config_ignore_scripts', 'INIT_CWD'])
    assert.equal(env[key], undefined);
});

test('publication requires both verified scenarios and the exact tested bytes', t => {
  const dir = mkdtempSync(join(tmpdir(), 'anseronui-candidate-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { version } = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url)));
  const filename = 'anseronui-' + version + '.tgz';
  const integrity = 'sha512-' + createHash('sha512').update('tested').digest('base64');
  const passed = { status: 'passed', proof: 'verified' };
  const record = (scenarios, status = 'passed', localProvider) => writeFileSync(join(dir, 'verification.json'),
    JSON.stringify({ version, filename, status, scenarios, integrity, localProvider }));
  writeFileSync(join(dir, filename), 'tested');
  record({ consumer: passed });
  assert.throws(() => checkCandidate(dir), /upgrade/);
  record({ consumer: passed, upgrade: { ...passed, proof: 'not-run' } });
  assert.throws(() => checkCandidate(dir));
  record({ consumer: passed, upgrade: passed }, 'failed');
  assert.throws(() => checkCandidate(dir));
  record({ consumer: passed, upgrade: passed }, 'passed', 'sha512-local');
  assert.throws(() => checkCandidate(dir), /local provider/);
  record({ consumer: passed, upgrade: passed });
  assert.equal(checkCandidate(dir), filename);
  writeFileSync(join(dir, filename), 'repacked');
  assert.throws(() => checkCandidate(dir), /archive changed/);
});

test('same-version providers are distinguished by lockfile origin and integrity', t => {
  const dir = mkdtempSync(join(tmpdir(), 'anseronui-provider-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'local.tgz');
  writeFileSync(file, 'tested');
  const entry = {
    version: '0.5.0', resolved: 'file:local.tgz',
    integrity: 'sha512-' + createHash('sha512').update('tested').digest('base64'),
  };
  assert.equal(lockedProvider(entry, dir), file);
  assert.equal(lockedProvider({ ...entry, resolved: 'https://registry.npmjs.org/ts2lean' }, dir), undefined);
  writeFileSync(file, 'other build');
  assert.throws(() => lockedProvider(entry, dir), /differs from package-lock/);
});
