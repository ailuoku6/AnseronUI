import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { verify } from '../../.github/scripts/idroid/verify.mjs';

function display(scale, { patch = true, text = true, swap = false } = {}) {
  const width = 400 * scale, height = 320 * scale;
  const data = Buffer.alloc(width * height * 4);
  for (let y = -100 * scale; y < 100 * scale; y++) {
    for (let x = -140 * scale; x < 140 * scale; x++) {
      const color = y < 0 ? ((x < 0) !== swap ? 0xff0000ff : 0x0000ffff)
        : !patch ? 0xff0000ff : text && y < 20 * scale && Math.abs(x) < 20 * scale ? 0xffffffff : 0x008040ff;
      data.writeUInt32BE(color, 4 * ((y + height / 2) * width + x + width / 2));
    }
  }
  return { width, height, data };
}

test('iDroid accepts the patched scene across screen scales', () => {
  for (const scale of [1, 2, 3]) assert.equal(verify(display(scale)).scale, scale);
});

test('iDroid rejects blank, swapped, unpatched and missing-text frames', () => {
  const blank = display(1);
  blank.data.fill(0);
  assert.throws(() => verify(blank), /blue view/);
  assert.throws(() => verify(display(2, { swap:true })), /blue view/);
  assert.throws(() => verify(display(1, { patch:false })), /PatchProps/);
  assert.throws(() => verify(display(3, { text:false })), /text pixels/);
});

test('iDroid boots each guest and requires its final screenshot before success', () => {
  const workflow = parse(readFileSync('.github/workflows/idroid.yml', 'utf8'));
  assert.deepEqual(workflow.on.push.branches, ['experiment/linux-apple-ci']);
  assert.equal(workflow.on.pull_request, undefined);
  const job = workflow.jobs.renderer;
  assert.equal(job['runs-on'], 'ubuntu-24.04-arm');
  assert.deepEqual(job.strategy.matrix.system, ['ios', 'macos']);
  const boot = job.steps.findIndex(s => s.uses?.endsWith('/actions/boot-and-test'));
  assert.ok(boot > 0);
  assert.match(job.steps[boot].with['ui-script'], /shot renderer\.png/);
  assert.match(job.steps[boot + 1].run, /verify\.mjs .*view\.png/);
  assert.match(job.steps[boot + 2].run, /verify\.mjs .*renderer\.png/);
  assert.ok(!job.steps.some(s => s['continue-on-error']));
});
