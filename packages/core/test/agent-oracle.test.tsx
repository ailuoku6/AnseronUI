import { it, expect } from 'vitest';
import { VariableHeightLayout } from '../../ui/src/virtual-layout.js';
import { propPatch, patchProps, CommitAssembler } from '@anseronui/protocol';
import { definePage, TextInput, View, useEffect, useServices, useState } from '@anseronui/ui';
import { TestHost } from './host-harness.js';
import { ReferenceRuntime } from '../src/runtime.js';
import type { InputPayload } from '@anseronui/protocol';
import { isDeepStrictEqual } from 'node:util';

type Change = { index: number; height: number; offset: number };
function compare(steps: Change[]) {
  const heights = Array(30).fill(40) as number[],
    tree = new VariableHeightLayout();
  tree.reset(
    heights.map((_, i) => String(i)),
    40,
  );
  for (const { index, height, offset } of steps) {
    heights[index] = height;
    tree.measure(String(index), height, tree.generation);
    const sum = (n: number) => heights.slice(0, n).reduce((a, b) => a + b, 0);
    const at = (v: number) => {
      const i = heights.findIndex((_, i) => sum(i + 1) > v);
      return i < 0 ? 29 : i;
    };
    const expected = {
      offset: sum(index),
      range: { start: at(Math.max(0, offset - 20)), end: at(offset + 100 + 20) + 1 },
    };
    const actual = { offset: tree.offset(index), range: tree.range(offset, 100, 20) };
    if (!isDeepStrictEqual(actual, expected)) return { expected, actual };
  }
}
it('compares position queries with independent prefix sums and minimizes failing traces', () => {
  for (let seed = 1; seed <= (process.env.EXTENDED_ORACLE ? 100 : 4); seed++) {
    let state = seed;
    const next = (n: number) => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) % n;
    const steps = Array.from({ length: 80 }, () => ({
      index: next(30),
      height: next(80) + 1,
      offset: next(1500),
    }));
    if (compare(steps)) {
      let minimal = steps;
      for (let i = steps.length - 1; i >= 0; i--) {
        const candidate = minimal.filter((_, j) => j !== i);
        if (compare(candidate)) minimal = candidate;
      }
      throw Error(JSON.stringify({ seed, steps, minimal, ...compare(minimal) }));
    }
  }
});
it('patch application matches full props and incomplete commits stay buffered', () => {
  const base = { opacity: 0.7, text: 'old' },
    next = { text: 'updated' };
  const patch = propPatch(base, next);
  expect(patchProps(base, patch.set, patch.unset)).toEqual(next);
  const a = new CommitAssembler();
  a.accept({
    type: 'CommitBegin',
    revision: 1,
    baseRevision: 0,
    transactionId: 1,
    chunkCount: 2,
    commandCount: 2,
    totalBytes: 100,
  });
  expect(() => a.accept({ type: 'CommitEnd', transactionId: 1 })).toThrow('INCOMPLETE_COMMIT');
});
it('rejects stale input and cancels detached requests', async () => {
  let toggle = () => {},
    delivered = 0;
  const inputs: string[] = [];
  function Leaf() {
    const services = useServices();
    useEffect(() => {
      void services.invoke('demo', 'delayed').then(
        () => delivered++,
        () => {},
      );
    }, []);
    return <TextInput value="old" onChangeText={(s) => inputs.push(s)} />;
  }
  const host = new TestHost(
    definePage('owner', () => {
      const [on, set] = useState(true);
      toggle = () => set(false);
      return on ? <Leaf /> : <View />;
    }),
  );
  try {
    await host.mount('owner');
    const module = host.outputs.find((p) => p.type === 'InvokeModule' && p.module === 'demo');
    if (module?.type !== 'InvokeModule') throw Error('No module');
    for (const inputRevision of [2, 1]) {
      host.send({
        type: 'InputChange',
        nodeId: [...host.nodes.keys()][0],
        revision: host.revision,
        inputRevision,
        value: 'new',
      });
      await host.settle();
    }
    expect(inputs).toEqual(['new']);
    toggle();
    await host.settle();
    host.send({ type: 'ModuleResult', requestId: module.requestId, ok: true, value: 'null' });
    await host.settle();
    expect(host.outputs).toContainEqual({ type: 'CancelRequest', requestId: module.requestId });
    expect(delivered).toBe(0);
  } finally {
    host.runtime.dispose();
  }
});
it('only publishes after the matching ACK and rejects a retired generation', () => {
  let calls = 0,
    sequence = 0;
  const runtime = new ReferenceRuntime({
    bundleBuildId: 'demo',
    pages: [
      definePage('demo', () => {
        useEffect(() => {
          calls++;
        }, []);
        return <View />;
      }),
    ],
  });
  const send = (payload: InputPayload) => {
    runtime.post({
      protocolMajor: 2,
      protocolMinor: 0,
      runtimeEpoch: 1,
      bundleBuildId: 'demo',
      surfaceId: 1,
      surfaceGeneration: 1,
      sequence: ++sequence,
      ackSequence: 0,
      payload,
    });
    return runtime.step();
  };
  try {
    const create = { type: 'CreateSurface', page: 'demo', width: 100, height: 100 } as const;
    send(create);
    send({ type: 'CommitAck', revision: 2 });
    expect(calls).toBe(0);
    send({ type: 'CommitAck', revision: 1 });
    send({ type: 'CommitAck', revision: 1 });
    expect(calls).toBe(1);
    send({ type: 'DestroySurface' });
    sequence = 0;
    expect(send(create)).toEqual([]);
  } finally {
    runtime.dispose();
  }
});
