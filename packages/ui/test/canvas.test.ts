import { afterEach, expect, it, vi } from 'vitest';
import { Canvas, drawCanvas, setHookDispatcher, useAnimationFrame } from '../src/index.js';
import type { HookDispatcher, EffectSetup, NodeHandle } from '../src/index.js';

afterEach(() => setHookDispatcher(null));

it('records logical coordinates, negative sizes, alpha and independent paths', async () => {
  const node = Canvas({ onDraw: c => {
    c.fillStyle = '#abc';
    c.fillRect(8, 20, -5, -10);
    c.clearRect(0, 0, 1, 1);
    c.strokeStyle = '#12345680';
    c.lineWidth = 2;
    c.strokeRect(0, 0, 12, 12);
    c.beginPath(); c.lineTo(2, 3); c.lineTo(4, 5); c.closePath(); c.stroke(); c.fill();
  } });
  expect(node.props).toMatchObject({ name: 'AnseronUI.Canvas', nativeProps: { commands: [
    8,3,10,5,10,0xaabbccff, 7,0,0,1,1, 9,0,0,12,12,0x12345680,2,
    0,1,2,3,2,4,5,3,5,0x12345680,2,4,0xaabbccff,
  ] } });
  const invoke = vi.fn().mockResolvedValue(null);
  await drawCanvas({ invoke } as unknown as NodeHandle, c => {
    c.arc(1, 2, 3, 0, -2*Math.PI, true);
    c.fill();
  });
  const [method, {commands}] = invoke.mock.calls[0];
  expect(method).toBe('draw');
  expect(commands.slice(0,4)).toEqual([1,4,2,6]);
  expect(commands).toHaveLength(3+7*4+2);
  expect(commands[5]).toBeLessThan(2);
  expect(commands.slice(-2)).toEqual([4,255]);
  expect(() => Canvas({onDraw: c => c.arc(0,0,-1,0,1)})).toThrow('INVALID_CANVAS_ARC');
  expect(() => Canvas({onDraw: c => c.lineTo(Infinity,0)})).toThrow('INVALID_CANVAS_NUMBER');
  expect(() => Canvas({onDraw: c => { c.fillStyle = 'red'; c.fill(); }})).toThrow('INVALID_CANVAS_COLOR');
});

it('waits for a slow draw, drops late ticks, and resets delta on visibility changes', async () => {
  const pending: Array<(time: number) => void> = [];
  let visibility!: (visible: boolean) => void;
  const unsubscribe = vi.fn();
  const cleanups: Array<() => void> = [];
  setHookDispatcher({
    services: () => ({
      page: {isVisible: () => true, subscribe: (fn: typeof visibility) => { visibility = fn; return unsubscribe; }},
      invoke: () => new Promise<number>(resolve => pending.push(resolve)),
    }),
    ref: (current: unknown) => ({current}),
    effect: (setup: EffectSetup) => { const cleanup = setup(); if (cleanup) cleanups.push(cleanup); },
  } as unknown as HookDispatcher);
  let release!: () => void;
  const draw = vi.fn().mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve; }));
  useAnimationFrame(draw);
  pending.shift()!(100);
  await Promise.resolve();
  expect(draw).toHaveBeenCalledWith(100,0);
  expect(pending).toHaveLength(0);
  release(); await Promise.resolve();
  pending.shift()!(125);
  await Promise.resolve(); await Promise.resolve();
  expect(draw).toHaveBeenLastCalledWith(125,25);
  visibility(false);
  pending.shift()!(150); await Promise.resolve();
  expect(draw).toHaveBeenCalledTimes(2);
  visibility(true);
  pending.shift()!(500); await Promise.resolve(); await Promise.resolve();
  expect(draw).toHaveBeenLastCalledWith(500,0);
  cleanups.forEach(fn => fn());
  pending.shift()!(550); await Promise.resolve();
  expect(draw).toHaveBeenCalledTimes(3);
  expect(unsubscribe).toHaveBeenCalledOnce();
  expect(pending).toHaveLength(0);
});
