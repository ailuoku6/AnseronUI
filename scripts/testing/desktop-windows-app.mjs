import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { buildWindows, runWindows } from '../windows-app.mjs';

const config = JSON.parse(readFileSync('scripts/testing/fixtures/desktop-linux/config.json', 'utf8'));

config.app.name = 'AnseronUI Windows Smoke';
config.app.applicationId = 'org.anseronui.smoke.windows';
const core = resolve('.verification/core-windows-x64');
buildWindows({ framework: process.cwd(), app: process.cwd(), config, core });
const resultPath = resolve('.verification/windows/smoke.log');
rmSync(resultPath, { force: true });
runWindows(process.cwd(), config, { regression: true });
assert.match(readFileSync(resultPath, 'utf8'), /WINUI_RENDERER_REGRESSIONS_PASSED/);
rmSync(resultPath, { force: true });
runWindows(process.cwd(), config, { smoke: true });
assert.ok(existsSync(resultPath), 'WinUI smoke host did not write a renderer result');
const commits = readFileSync(resultPath, 'utf8').match(/WINUI_RENDERER_COMMIT revision=\d+ nodes=\d+/g) ?? [];
assert.ok(commits.length >= 2, 'WinUI host did not apply the click-driven Core update');
console.log('WinUI host rendered the Core page, sent a native tap and applied the updated commit');
