import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { readFileSync } from 'node:fs';
import { buildLinux } from '../linux-app.mjs';

const configPath = resolve('scripts/testing/fixtures/desktop-linux/config.json');
const config = JSON.parse(readFileSync(configPath, 'utf8'));
buildLinux({ framework: process.cwd(), app: process.cwd(), config, core: resolve('.verification/core-linux-x64'), tests: true });
const host = resolve('.verification/linux/build/anseronui-linux-host');
const regression = spawnSync('xvfb-run', ['-a', resolve('.verification/linux/build/anseronui-linux-renderer-test')], { encoding: 'utf8', timeout: 30000 });
assert.equal(regression.status, 0, regression.stdout + regression.stderr);
console.log(regression.stdout);
const result = spawnSync('xvfb-run', ['-a', host, config.buildId, 'smoke', config.app.applicationId], {
  cwd: process.cwd(), encoding: 'utf8', timeout: 30000,
  env: { ...process.env, ANSERONUI_SMOKE_EXIT: '1', GTK_A11Y: 'none' },
});
if (result.error) throw result.error;
assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
const commits = result.stdout.match(/GTK_RENDERER_COMMIT revision=\d+ nodes=\d+/g) ?? [];
assert.ok(commits.length >= 2, `${result.stdout}\n${result.stderr}`);
console.log('GTK host rendered the Core page, sent a native tap and applied the updated commit');
