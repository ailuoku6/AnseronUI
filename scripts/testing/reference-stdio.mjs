import { createInterface } from 'node:readline';
import { ReferenceRuntime } from '../../packages/core/src/runtime.ts';
import { counterPage } from '../../examples/counter/page.tsx';
const runtime = new ReferenceRuntime({ bundleBuildId: 'anseronui-demo', pages: [counterPage] });
try {
  for await (const line of createInterface({ input: process.stdin })) {
    if (line) runtime.post(JSON.parse(line));
    console.log(JSON.stringify(runtime.step()));
  }
} finally {
  runtime.dispose();
}
