import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DevtoolsHub } from '../src/hub.ts';
import { inspectQuery } from '../src/query.ts';

test('layout issues use full snapshots and reject expired versions', () => {
  const hub = new DevtoolsHub();
  const query = (name: string, q = '') => inspectQuery(hub, name, new URLSearchParams('pagerId=a&' + q));
  for (let seq = 1; seq <= 21; seq++)
    hub.ingest({
      pagerId: 'a',
      protocol: 1,
      type: 'snapshot',
      ts: Date.now(),
      seq,
      nodes: [
        {
          id: 1,
          parentId: 0,
          tag: 'ScrollView',
          rect: { x: 0, y: 0, width: 100, height: 100 },
          props: {},
          children: [2],
        },
        {
          id: 2,
          parentId: 1,
          tag: 'Button',
          rect: { x: 0, y: 200, width: seq, height: 30 },
          props: {},
          children: [],
        },
      ],
    });
  assert.deepEqual(
    (query('layout').body as any).issues.map((i: any) => i.code),
    ['SMALL_TARGET'],
  );
  assert.equal((query('accessibility').body as any).issues[0].code, 'MISSING_LABEL');
  assert.equal(query('diff', 'before=1&after=21').status, 404);
  assert.equal((query('diff', 'before=2&after=21').body as any).changed[0].id, 2);
});
