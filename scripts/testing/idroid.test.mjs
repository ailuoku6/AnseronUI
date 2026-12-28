import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { measure } from '../../.github/scripts/idroid/benchmark.mjs';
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

test('iDroid boots iOS and requires its final screenshot before success', () => {
  const workflow = parse(readFileSync('.github/workflows/idroid.yml', 'utf8'));
  assert.deepEqual(Object.keys(workflow.on), ['workflow_call']);
  assert.equal(workflow.on.pull_request, undefined);
  const job = workflow.jobs.renderer;
  assert.equal(job['runs-on'], 'ubuntu-24.04-arm');
  const boot = job.steps.findIndex(s => s.uses?.endsWith('/actions/boot-and-test'));
  assert.ok(boot > 0);
  assert.equal(job.steps[boot].with.system, 'ios');
  assert.match(job.steps[boot].with['ui-script'], /shot renderer\.png/);
  assert.match(job.steps[boot + 1].run, /verify\.mjs .*view\.png/);
  assert.match(job.steps[boot + 2].run, /verify\.mjs .*renderer\.png/);
  assert.ok(!job.steps.some(s => s['continue-on-error']));
});

test('Embercore runs the Intel guest and checks both AppKit and panel pixels', () => {
  const workflow = parse(readFileSync('.github/workflows/embercore.yml', 'utf8'));
  assert.deepEqual(Object.keys(workflow.on), ['workflow_call']);
  assert.equal(workflow.on.pull_request, undefined);
  const job = workflow.jobs.appkit;
  assert.equal(job['runs-on'], 'ubuntu-24.04');
  const source = job.steps.find(s => s.with?.repository === 'sn1wfy/embercore');
  assert.match(source.with.ref, /^[a-f0-9]{40}$/);
  assert.ok(job.steps.some(s => s.run?.includes('capture.sh')));
  assert.ok(!job.steps.some(s => s['continue-on-error']));
  const capture = readFileSync('.github/scripts/embercore/capture.sh', 'utf8');
  assert.match(capture, /scripts\/boot\.sh --panel/);
  assert.match(capture, /scripts\/dev\/grab\.py "\$out\/renderer.png"/);
  for (const file of ['view', 'renderer']) assert.ok(capture.includes('node "$verify" "$out/' + file + '.png"'));
});

test('guest benchmark checks the sample count, values and nearest-rank percentiles', () => {
  const values = Array.from({ length:64 }, (_, i) => 64 - i);
  assert.deepEqual(measure({ patchLayoutMs:values }), { samples:64, p50Ms:32, p95Ms:61 });
  assert.equal(values[0], 64);
  for (const bad of [[], values.slice(1), ...[0, -1, null, Infinity, '1'].map(v => [v, ...values.slice(1)])]) {
    assert.throws(() => measure({ patchLayoutMs:bad }), /64 positive/);
  }
});
