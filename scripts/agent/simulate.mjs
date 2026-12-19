import { createCompileProgram } from '../../packages/ui-compiler/src/program.ts';
import { SimulationHost } from '../../packages/core/src/simulation-host.ts';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { spawnSync } from 'node:child_process';
import { parse } from 'yaml';
import { setTimeout as schedule, clearTimeout as cancel } from '../../packages/ui/src/timers.ts';
import * as ts from 'typescript/unstable/ast';

function read(path) {
  const source = readFileSync(path, 'utf8');
  const flow = path.endsWith('.json')
    ? JSON.parse(source)
    : parse(source, { maxAliasCount: 0, schema: 'core' });
  if (!flow?.page || !Array.isArray(flow.steps) || flow.steps.length > 1000)
    throw Error('Invalid flow ' + path);
  return { ...flow, path };
}
function affected(app, pages, flows) {
  const git = (...args) => spawnSync('git', args, { cwd: app, encoding: 'utf8' });
  const diff = git('diff', '--relative', '--name-only', '-z', 'HEAD', '--', '.'),
    extra = git('ls-files', '-z', '--others', '--exclude-standard');
  if (diff.status || extra.status) return flows;
  const changed = new Set(
    (diff.stdout + extra.stdout)
      .split('\0')
      .filter(Boolean)
      .map((f) => resolve(app, f)),
  );
  if (!changed.size || [...changed].some((f) => !f.match(/\.(tsx?|flow\.(json|ya?ml))$/))) return flows;
  const covered = new Set(flows.map((f) => f.path));
  const impacted = new Set(),
    reverse = new Map();
  const known = new Set(pages.map((p) => p.name));
  for (const page of pages) {
    const program = createCompileProgram([page.path], { module: 'esnext', moduleResolution: 'bundler' });
    let dynamic = false;
    function visit(node) {
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        ['push', 'replace'].includes(node.expression.name.text)
      ) {
        const target = node.arguments[0];
        if (target && ts.isStringLiteral(target) && known.has(target.text)) {
          if (!reverse.has(target.text)) reverse.set(target.text, new Set());
          reverse.get(target.text).add(page.name);
        } else if (/router/i.test(node.expression.expression.getText())) dynamic = true;
      }
      node.forEachChild(visit);
    }
    let sources;
    try { sources = program.getSourceFiles(); } finally { program.dispose(); }
    for (const file of sources) {
      if (file.isDeclarationFile || file.fileName.includes('/node_modules/')) continue;
      covered.add(file.fileName);
      if (changed.has(file.fileName)) impacted.add(page.name);
      visit(file);
    }
    if (dynamic) return flows;
  }
  if ([...changed].some((f) => !covered.has(f))) return flows;
  for (const name of impacted) for (const origin of reverse.get(name) ?? []) impacted.add(origin);
  const subset = flows.filter((f) => changed.has(f.path) || impacted.has(f.page));
  return subset.length ? subset : flows;
}
export async function run({ app, pages, command, arg, opts }) {
  const dir = join(app, 'flows');
  let flows = arg
    ? [read(resolve(arg))]
    : command === 'simulate'
      ? [{ page: opts.page ?? pages[0].name, steps: [] }]
      : existsSync(dir)
        ? readdirSync(dir, { recursive: true })
            .filter((f) => /\.flow\.(json|ya?ml)$/.test(f))
            .sort()
            .map((f) => read(join(dir, f)))
        : [];
  if (opts.page) flows = flows.filter((f) => f.page === opts.page);
  if (opts.affected) flows = affected(app, pages, flows);
  if (!flows.length) throw Error('No matching flow in ' + dir);
  const results = [];
  const log = console.log;
  const realNow = Date.now;
  const realTimers = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout };
  try {
    console.log = console.error;
    for (const flow of flows) {
      const hosts = new Set();
      async function create(pageName) {
        const page = pages.find((p) => p.name === pageName);
        if (!page) throw Error('Unknown page ' + pageName);
        const entry = (await import(pathToFileURL(page.path).href))[page.export];
        if (typeof entry?.component !== 'function') throw Error('Invalid page ' + pageName);
        const host = new SimulationHost({ ...entry, name: pageName });
        hosts.add(host);
        return host;
      }
      const host = await create(flow.page);
      try {
        // Scope the virtual clock to page execution. Imports and CLI I/O use Node timers.
        globalThis.setTimeout = schedule;
        globalThis.clearTimeout = cancel;
        results.push(await simulate(host, flow, create));
      } finally {
        try {
          for (const instance of hosts) instance.runtime.dispose();
        } finally {
          Date.now = realNow;
          Object.assign(globalThis, realTimers);
        }
      }
    }
  } finally {
    console.log = log;
  }
  return { ok: true, runtime: 'ReferenceRuntime', results };
}
async function simulate(h, flow, create) {
  let pending = new Map(),
    width = flow.width ?? 375,
    height = flow.height ?? 812;
  const root = { page: flow.page, params: flow.params ?? {}, host: h, pending };
  const navigation = [];
  const trace = [],
    snapshots = [],
    stack = [root],
    events = {};
  let now = 0,
    inputRevision = 0,
    step = 0,
    mounted = false,
    visible = true;
  Date.now = () => now;
  const reply = (p, value, ok = true) => {
    pending.delete(p.requestId);
    h.send({
      type: 'ModuleResult',
      requestId: p.requestId,
      ok,
      value:
        ok && !(p.module === 'http' && p.method === 'getText')
          ? JSON.stringify(value ?? null)
          : String(value),
    });
  };
  const receive = (p) => {
    if (p.type === 'CancelRequest') pending.delete(p.requestId);
    if (p.type !== 'InvokeModule' || p.module === '__view') return;
    const service = p.module + '.' + p.method;
    if (p.module === 'router') {
      if (['push', 'replace', 'pop'].includes(p.method))
        navigation.push({ method: p.method, ...JSON.parse(p.argument) });
      return reply(p, p.method === 'current' ? stack.at(-1).page : (stack.at(-1).params ?? {}));
    }
    if (Object.hasOwn(flow.services ?? {}, service)) return reply(p, flow.services[service]);
    pending.set(p.requestId, {
      ...p,
      service,
      due: p.module === 'timer' ? now + Number(p.argument) : Infinity,
    });
  };
  const snapshot = () => Array.from(h.nodes, ([id, node]) => ({ id, ...node }));
  const mount = async () => {
    visible = true;
    h.onOutput = receive;
    await h.mount(stack.at(-1).page, width, height);
    mounted = true;
  };
  async function navigate() {
    for (let hops = 0; navigation.length; hops++) {
      if (hops >= 32 || (navigation[0].method === 'push' && stack.length >= 64))
        throw Error('Navigation limit');
      const action = navigation.shift();
      if (action.method === 'pop' && stack.length === 1) continue;
      if (action.method === 'push') {
        h.send({ type: 'SurfaceVisibility', visible: false });
      } else {
        h.send({ type: 'DestroySurface' });
        stack.pop();
      }
      await h.settle();
      if (action.method !== 'push') h.runtime.dispose();
      if (action.method === 'pop') {
        ({ host: h, pending } = stack.at(-1));
        visible = true;
        h.send({ type: 'Resize', width, height });
        h.send({ type: 'SurfaceVisibility', visible: true });
        await h.settle();
      } else {
        h = await create(action.page);
        pending = new Map();
        stack.push({ ...action, host: h, pending });
        await mount();
      }
    }
  }
  try {
    if (!Object.hasOwn(flow.steps[0] ?? {}, 'mount')) {
      await mount();
      await navigate();
    }
    for (const action of flow.steps) {
      step++;
      if (!action || typeof action !== 'object' || Object.keys(action).length !== 1)
        throw Error('Specify exactly one operation');
      const [op, a] = Object.entries(action)[0];
      if (!mounted && op !== 'mount' && op !== 'expect' && op !== 'trace') throw Error('Page is not mounted');
      const id = typeof a === 'string' ? a : a?.testID;
      if (op === 'expect' && !id && Object.keys(a ?? {}).some((k) => !['route', 'eventCount'].includes(k)))
        throw Error('Expected testID');
      const matches = id ? snapshot().filter((n) => n.props.testID === id) : [];
      if (
        ['tap', 'input', 'scroll', 'nativeEvent'].includes(op) ||
        (op === 'expect' && id && a.exists !== false)
      ) {
        if (matches.length !== 1) throw Error('Expected one node ' + id + ', found ' + matches.length);
      }
      if (['tap', 'input', 'scroll', 'nativeEvent'].includes(op) && !visible) throw Error('Page is hidden');
      const n = matches[0],
        envelope = { nodeId: n?.id, revision: h.revision };
      trace.push({ step, op, now, revision: h.revision });
      switch (op) {
        case 'mount':
          if (mounted) throw Error('Already mounted');
          await mount();
          break;
        case 'resize':
          width = a.width;
          height = a.height;
          h.send({ type: 'Resize', width, height });
          break;
        case 'hide':
        case 'show':
          visible = op === 'show';
          h.send({ type: 'SurfaceVisibility', visible: op === 'show' });
          break;
        case 'back':
          h.send({ type: 'BackPress' });
          break;
        case 'unmount':
          for (const entry of stack.slice(1)) entry.host.runtime.dispose();
          stack.splice(1);
          ({ host: h, pending } = stack[0]);
          h.send({ type: 'DestroySurface' });
          await h.settle();
          h.nodes.clear();
          h.generation++;
          h.sequence = h.ack = h.revision = inputRevision = 0;
          pending.clear();
          navigation.length = 0;
          mounted = false;
          break;
        case 'tap':
          if (n.props.disabled) throw Error('Disabled control ' + id);
          h.send({ ...envelope, type: 'Tap' });
          break;
        case 'input':
          if (
            n.kind !== 'TextInput' ||
            typeof a.value !== 'string' ||
            n.props.editable === false ||
            n.props.disabled
          )
            throw Error('Invalid text input ' + id);
          h.send({ ...envelope, type: 'InputChange', value: a.value, inputRevision: ++inputRevision });
          break;
        case 'nativeEvent':
        case 'scroll': {
          const { testID, ...args } = a;
          h.send({ ...args, ...envelope, type: 'NativeEvent', event: op === 'scroll' ? 'scroll' : a.event });
          break;
        }
        case 'advanceTime': {
          if (!Number.isFinite(a) || a < 0) throw Error('Invalid duration');
          const end = now + a;
          for (let i = 0; ; i++) {
            const next = [...pending.values()].filter((p) => p.due <= end).sort((x, y) => x.due - y.due)[0];
            if (!next) break;
            if (i >= 1000) throw Error('Timer limit');
            now = Math.max(now, next.due);
            reply(next, null);
            await h.settle();
            await navigate();
          }
          now = end;
          break;
        }
        case 'resolve':
        case 'reject': {
          const p = [...pending.values()].find((p) => p.service === a.service);
          if (!p) throw Error('No pending service ' + a.service);
          reply(p, a.result ?? a.error, op === 'resolve');
          break;
        }
        case 'snapshot':
          snapshots.push(structuredClone(snapshot()));
          break;
        case 'diff': {
          const before = snapshots.at(-1);
          if (!before) throw Error('Missing snapshot');
          const after = snapshot();
          trace.at(-1).changed = Array.from(new Set([...before, ...after].map((n) => n.id))).filter(
            (id) =>
              !isDeepStrictEqual(
                before.find((n) => n.id === id),
                after.find((n) => n.id === id),
              ),
          );
          break;
        }
        case 'trace':
          trace.at(-1).outputs = h.outputs.map((p) => p.type);
          break;
        case 'settle':
          break;
        case 'expect': {
          if (!a || typeof a !== 'object' || !Object.keys(a).some((k) => k !== 'testID'))
            throw Error('Empty assertion');
          const actual = {
            exists: !!n,
            visible:
              mounted &&
              visible &&
              !!n?.frame &&
              n.frame.width > 0 &&
              n.frame.height > 0 &&
              n.props.opacity !== 0,
            text: n?.props.text,
            value: n?.props.value,
            frame: n?.frame,
            props: n?.props,
            route: stack.at(-1).page,
            eventCount: events,
          };
          for (const [k, v] of Object.entries(a)) {
            if (k === 'testID') continue;
            const value = actual[k];
            if (
              !Object.hasOwn(actual, k) ||
              !(v && typeof v === 'object'
                ? Object.entries(v).every(([key, x]) => isDeepStrictEqual(value?.[key], x))
                : isDeepStrictEqual(v, value))
            )
              throw Error(k + ' expected ' + JSON.stringify(v) + ' got ' + JSON.stringify(value));
          }
          break;
        }
        default:
          throw Error('Unknown step ' + op);
      }
      if (['tap', 'input', 'nativeEvent', 'scroll'].includes(op)) events[op] = (events[op] ?? 0) + 1;
      const output = await h.settle();
      if (
        op === 'back' &&
        !navigation.length &&
        output.some((p) => p.type === 'BackPressResult' && !p.consumed) &&
        stack.length > 1
      )
        navigation.push({ method: 'pop' });
      await navigate();
    }
    const unknown = stack.flatMap((entry) => [...entry.pending.values()]).filter((p) => p.module !== 'timer');
    if (unknown.length) throw Error('Unstubbed service ' + unknown[0].service);
    return { page: flow.page, trace, nodes: snapshot(), snapshots, route: stack.at(-1).page };
  } catch (e) {
    throw Error((flow.path ?? flow.page) + ' step ' + step + ': ' + e.message);
  }
}
