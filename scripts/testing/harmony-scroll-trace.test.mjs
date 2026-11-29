import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyHarmonyScrollTrace } from './harmony-scroll-trace.mjs';

function trace({ jump = false, gap = false, stopped = false, preempted = false } = {}) {
  const log = [], emit = line => log.push('AnseronScroll: ' + line);
  for (let swipe = 0; swipe < 4; swipe++) {
    emit('start node=10');
    const direction = swipe % 2 ? -1 : 1;
    for (let frame = 0; frame < 40; frame++) {
      if (frame === 20) { emit('anchor node=10 delta=300 active=1'); emit('consume node=10 delta=300'); }
      const stoppedFrame = stopped && frame >= 20;
      const position = 1000 + direction * (stoppedFrame ? 19 : frame) * 3;
      emit(`frame node=10 y=${position} travel=${position} error=${jump && frame === 21 ? 100 : .25} matched=20 rows=7 gap=${gap && frame === 22 ? 60 : 0}`);
      if (preempted && swipe === 0 && frame === 21) emit('start node=10');
    }
    emit('stop node=10');
  }
  return log.join('\n');
}

test('Harmony scroll gate accepts retained rows and inertia continuing through corrections', () => {
  const result = verifyHarmonyScrollTrace(trace());
  assert.equal(result.frames, 160);
  assert.equal(result.maxAnchorErrorVp, .25);
  assert.equal(result.continuedFlings, 4);
});
test('Harmony scroll gate ignores a correction window preempted by a new gesture', () => {
  const result = verifyHarmonyScrollTrace(trace({ preempted: true }));
  assert.ok(result.continuedFlings >= 1);
});
test('Harmony scroll gate rejects row jumps, empty runway and an interrupted fling', () => {
  assert.throws(() => verifyHarmonyScrollTrace(trace({ jump: true })), /anchor jumped/);
  assert.throws(() => verifyHarmonyScrollTrace(trace({ gap: true })), /Uncovered viewport/);
  assert.throws(() => verifyHarmonyScrollTrace(trace({ stopped: true })), /stopped an active native fling/);
  assert.throws(() => verifyHarmonyScrollTrace(''), /Missing native frame samples/);
});
