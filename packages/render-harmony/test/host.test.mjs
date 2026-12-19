import test from 'node:test';
import assert from 'node:assert/strict';
import { loadETS } from './load-ets.mjs';
test('host teardown continues after cancellation, plugin and system listener failures', () => {
  const { host, native } = fixture(), released = [];
  const action = name => () => { released.push(name); };
  const failure = name => () => { released.push(name); throw new Error(name); };
  host.cancellations.set(1, failure('request')); host.cancellations.set(2, action('timer'));
  host.extensions = [{ dispose: failure('plugin') }, { dispose: action('plugin2') }];
  host.stopLinking = failure('linking'); host.events.onChange = () => {};
  host.systemWindow = { off: failure('window') }; host.netConnection = { unregister: action('network') };
  host.animations = { dispose: failure('animation') }; host.services = { dispose: action('services') };
  host.radio = { dispose: action('radio') }; host.media = { dispose: action('media') };
  native.close = action('core'); native.unmount = action('renderer');
  assert.doesNotThrow(() => host.finish());
  assert.deepEqual(released, ['request','timer','plugin','plugin2','linking','window','window','network','animation','services','radio','core','media','renderer']);
  host.finish(); assert.equal(released.length, 14);
  assert.equal(host.worker, 0); assert.equal(host.renderer, 0);
});
function fixture(measureText = () => ({ width: 40, height: 32 })) {
  const sent = [], scopes = [], accessibilityEvents = []; let inScope = false;
  const native = { profile() {}, performance: () => ({ adapterStepMs: 2, uiQueueMs: 1 }), post(worker, message, motionKey, sequence) { sent.push(JSON.parse(message)); return sequence; }, supportsModule: () => false, invokeView() { assert.equal(inScope, true); return { focused: true }; } };
  const clocks = [];
  const displaySync = { create() {
    const clock = {
      on(event, callback) { assert.equal(event, 'frame'); this.callback = callback; },
      off(event) { assert.equal(event, 'frame'); this.callback = undefined; },
      start() { this.running = true; },
      stop() { this.running = false; },
    };
    clocks.push(clock);
    return clock;
  } };
  const { HarmonyHost } = loadETS('HarmonyHost', {
    '@kit.ArkGraphics2D': { displaySync },
    './HarmonyMedia': {}, './HarmonyAnimation': {}, './HarmonyServices': {}, './HarmonyRadioServices': {}, './HarmonyApplicationServices': {},
    '@kit.ArkUI': { NodeContent: class {}, FontStyle: { Italic: 1, Normal: 0 }, window: { AvoidAreaType: { TYPE_SYSTEM: 0, TYPE_CUTOUT: 1, TYPE_NAVIGATION_INDICATOR: 4 } } },
    '@ohos.accessibility': { EventInfo: class { constructor(type, bundleName, triggerAction) { Object.assign(this, { type, bundleName, triggerAction }); } }, async sendAccessibilityEvent(event) { accessibilityEvents.push(event); } },
    '@kit.ImageKit': {}, '@kit.IMEKit': {}, '@kit.NetworkKit': {}, '@kit.AbilityKit': {}, '@ohos.promptAction': {}, '@kit.ArkData': {}, '@kit.NotificationKit': {}, '@kit.LocalizationKit': {},
    '@kit.BasicServicesKit': { systemDateTime: { getUptime: () => performance.now() * 1e6, TimeType: { STARTUP: 0 } } },
    '@kit.ArkTS': { util: { TextEncoder: class { encodeInto(value) { return new TextEncoder().encode(value); } } } }, 'libanseronui.so': native,
  }, { FontStyle: { Italic: 1, Normal: 0 } });
  const measures = [];
  const ui = { px2vp: n => n / 2, vp2px: n => n * 2, getMeasureUtils: () => ({ measureTextSize(value) { measures.push(value); return measureText(value); } }), runScopedTask(fn) { scopes.push(1); inScope = true; try { fn(); } finally { inScope = false; } } };
  const host = new HarmonyHost({ abilityInfo: { bundleName: 'org.anseronui.demo' } }, ui, 'test', 'home'); host.worker = 1; host.renderer = 1;
  return { host, native, sent, scopes, measures, accessibilityEvents, clocks };
}
test('touch bursts retain latest coordinates and contiguous sequences before the worker drains', () => {
  const { host, native } = fixture(), queued = [];
  native.post = (_worker, bytes, key, sequence) => {
    const envelope = JSON.parse(bytes);
    assert.equal(envelope.sequence, sequence);
    if (key && queued.at(-1)?.key === key) {
      envelope.sequence = queued.pop().envelope.sequence;
    }
    queued.push({ key, envelope });
    return envelope.sequence;
  };
  const touch = (event, pageX = 0, pointerId = 1, nodeId = 7, targetId = 8) =>
    host.send({ type: 'NativeEvent', event, nodeId, targetId, pointerId, revision: 1, pageX, touches: [{ pointerId, pageX }] });
  touch('touchDown');
  for (let i = 0; i < 500; i++) touch('touchMove', i);
  touch('touchUp', 499);
  touch('touchDown'); touch('touchMove', 600);
  touch('touchMove', 700, 2); touch('touchMove', 800, 2);
  touch('touchMove', 900, 2, 9); touch('touchMove', 1000, 2, 9, 10);
  touch('touchCancel', 1000, 2, 9, 10);
  host.send({ type: 'DestroySurface' });
  assert.deepEqual(queued.map(item => item.envelope.sequence), Array.from({ length: 10 }, (_, i) => i + 1));
  assert.deepEqual(queued.map(item => item.envelope.payload.event ?? item.envelope.payload.type),
    ['touchDown', 'touchMove', 'touchUp', 'touchDown', 'touchMove', 'touchMove', 'touchMove', 'touchMove', 'touchCancel', 'DestroySurface']);
  assert.equal(queued[1].envelope.payload.pageX, 499);
  assert.equal(queued[1].envelope.payload.touches[0].pageX, 499);
  assert.equal(queued[5].envelope.payload.pageX, 800);
  assert.equal(host.sequence, queued.at(-1).envelope.sequence);
});
test('worker-origin ref commands enter the ArkUI instance scope', async () => {
  const f = fixture();
  f.host.invoke({ requestId: 1, module: '__view', method: 'focus', argument: JSON.stringify({ nodeId: 7 }) });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.scopes.length, 1); assert.deepEqual(JSON.parse(f.sent[0].payload.value), { focused: true }); assert.equal(f.host.cancellations.size, 0);
});
test('window metrics combine system, cutout and navigation in logical units', () => {
  const { host } = fixture(); host.width = 400; host.height = 800;
  host.systemWindow = { getWindowAvoidArea(type) { return { topRect: { height: type === 1 ? 90 : 60 }, bottomRect: { height: type === 4 ? 40 : 0 }, leftRect: { width: 0 }, rightRect: { width: 0 } }; } };
  assert.deepEqual(JSON.parse(JSON.stringify(host.metrics())), { width: 400, height: 800, scale: 2, safeArea: { top: 45, right: 0, bottom: 20, left: 0 }, hingeStatus: 'unknown', reservedRegions: [] });
});
test('runtime inspection forwards Core statistics and resettable host counters', () => {
  const { host, sent } = fixture(); const reports = []; host.onRuntimeStats = values => reports.push(values);
  host.inspectRuntime(true, true); assert.equal(sent[0].payload.type, 'InspectRuntime'); assert.ok(host.hostMetrics.bridgeInputBytes > 0);
  host.output({ type: 'RuntimeStats', values: { nodes: 3 } }); assert.equal(reports[0].nodes, 3); assert.equal(reports[0].adapterStepMs, 2); assert.equal(reports[0].uiQueueMs, 1); assert.ok(reports[0].bridgeInputBytes > 0);
  host.inspectRuntime(false, true); assert.deepEqual(host.hostMetrics, {});
});
test('measurement uses the shared 16vp text baseline and input insets', () => {
  const f = fixture();
  f.host.output({ type: 'MeasureRequest', requestId: 1, nodeId: 2, kind: 'Text', text: 'OK', maxWidth: 200 });
  assert.equal(f.measures[0].fontSize, 16);
  assert.equal(f.measures[0].constraintWidth, undefined);
  assert.equal(f.measures[0].maxLines, undefined);
  const label = f.sent.at(-1).payload;
  assert.equal(label.type, 'MeasureResult');
  assert.equal(label.width, 21);
  assert.equal(label.height, 16);
  f.host.output({ type: 'MeasureRequest', requestId: 2, nodeId: 3, kind: 'TextInput', text: '', maxWidth: 200 });
  assert.equal(f.measures[1].fontSize, 16);
  const input = f.sent.at(-1).payload;
  assert.equal(input.width, 120);
  assert.equal(input.height, 32);
});
test('short text preserves intrinsic width for centered and trailing Flexily children', () => {
  // Model ArkUI: a constraint reserves the entire paragraph width, even for
  // a short label. Returning that width makes alignItems:center ineffective.
  const f = fixture(options => ({ width: options.constraintWidth ? 274 : 160, height: 36 }));
  for (const text of ['蓝色外阴影', '紫色外阴影']) {
    f.host.output({ type: 'MeasureRequest', requestId: 1, nodeId: 2, kind: 'Text', text, fontSize: 16, maxWidth: 137, props: { fontWeight: 'bold' } });
    assert.equal(f.sent.at(-1).payload.width, 81);
    assert.equal(f.sent.at(-1).payload.height, 18);
  }
  assert.ok(f.measures.every(options => options.constraintWidth === undefined));
  assert.ok(f.measures.every(options => options.fontWeight === 'bold'));
});
test('input and rich text retain their constrained measurement path', () => {
  const f = fixture(options => ({ width: options.constraintWidth ? 400 : 160, height: 32 }));
  for (const kind of ['TextInput', 'RichText']) {
    f.host.output({ type: 'MeasureRequest', requestId: 1, nodeId: 2, kind, text: 'content', fontSize: 16, maxWidth: 200 });
    assert.equal(f.sent.at(-1).payload.width, 200);
  }
  assert.equal(f.measures.length, 2);
  assert.ok(f.measures.every(options => options.constraintWidth === '200vp'));
});
test('overflowing text still wraps at the available width and preserves line limits', () => {
  const f = fixture(options => options.constraintWidth ? { width: 240, height: 96 } : { width: 600, height: 32 });
  f.host.output({ type: 'MeasureRequest', requestId: 1, nodeId: 2, kind: 'Text', text: 'A paragraph that wraps', fontSize: 16, maxWidth: 120, props: { numberOfLines: 3 } });
  assert.equal(f.measures.length, 2);
  assert.equal(f.measures[1].constraintWidth, '120vp');
  assert.equal(f.measures[1].maxLines, 3);
  assert.equal(f.sent.at(-1).payload.width, 120);
  assert.equal(f.sent.at(-1).payload.height, 48);
});
test('unlimited text omits the platform line limit for both measurement passes', () => {
  const f = fixture(options => ({ width: options.constraintWidth ? 240 : 600,
    height: options.constraintWidth ? (options.maxLines === 2 ? 96 : 144) : 48 }));
  for (const numberOfLines of [2, 0, 2, 0]) {
    f.host.output({ type: 'MeasureRequest', requestId: 1, nodeId: 2, kind: 'Text',
      text: 'AnseronUI 中文 English 🪿 paragraph that wraps', fontSize: 16, maxWidth: 120,
      props: { numberOfLines, lineHeight: 24 } });
    assert.equal(f.sent.at(-1).payload.height, numberOfLines ? 48 : 72);
    for (const options of f.measures.slice(-2)) {
      assert.equal(options.maxLines, numberOfLines || undefined);
      assert.equal(options.lineHeight, 24);
    }
  }
});
test('location and transfer subscription polls remain open and cancel ownership', async () => {
  const { host, sent } = fixture();
  host.invoke({ requestId: 1, module: 'events', method: 'next', argument: JSON.stringify({ id: 'watch', module: 'location' }) });
  host.events.emit('location', { latitude: 1 }); await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(JSON.parse(sent[0].payload.value), { latitude: 1 });
  host.invoke({ requestId: 2, module: 'events', method: 'next', argument: JSON.stringify({ id: 'progress', module: 'transfers' }) });
  host.cancel(2); await new Promise(resolve => setImmediate(resolve)); assert.equal(sent.length, 1); host.events.dispose();
});
test('SDK failures retain portable error classification', () => {
  const { serviceError } = loadETS('HarmonyErrors');
  assert.match(serviceError({ code: 201, message: 'not allowed' }), /^PERMISSION_DENIED/);
  assert.match(serviceError({ code: 401, message: 'bad input' }), /^INVALID_ARGUMENT/);
  assert.match(serviceError(new Error('CANCELLED')), /CANCELLED/);
});

test('oversized module results fail the request without poisoning the Core protocol', async () => {
  const { host, native, sent } = fixture(); native.supportsModule = () => true; native.invokeModule = async () => 'x'.repeat(65537);
  host.invoke({ requestId: 3, module: 'large', method: 'value', argument: '{}' }); await new Promise(resolve => setImmediate(resolve));
  assert.equal(sent[0].payload.ok, false); assert.match(sent[0].payload.value, /module result exceeds/); assert.equal(host.cancellations.size, 0);
});
test('non-JSON custom module results reject without leaking an active request', async () => {
  const { host, native, sent } = fixture(); native.supportsModule = () => true;
  const circular = {}; circular.self = circular; native.invokeModule = async () => circular;
  host.invoke({ requestId: 4, module: 'custom', method: 'value', argument: '{}' }); await new Promise(resolve => setImmediate(resolve));
  assert.equal(sent[0].payload.ok, false); assert.match(sent[0].payload.value, /not JSON serializable/); assert.equal(host.cancellations.size, 0);
});

test('async native view methods resolve their value and cancellation ignores late completion', async () => {
  const { host, native, sent } = fixture(); let resolve;
  native.invokeView = () => new Promise(done => { resolve = done; });
  host.invoke({requestId:7,module:'__view',method:'custom',argument:'{"nodeId":7}'});
  resolve({value:true}); await new Promise(done=>setImmediate(done));
  assert.equal(JSON.parse(sent[0].payload.value).value,true);
  host.invoke({requestId:8,module:'__view',method:'custom',argument:'{"nodeId":7}'});
  host.cancel(8);resolve({value:false});await new Promise(done=>setImmediate(done));assert.equal(sent.length,1);
});

test('lineHeight reaches intrinsic and constrained native text measurement', () => {
  const f = fixture(options => ({ width: options.constraintWidth ? 160 : 600, height: 120 }));
  f.host.output({ type: 'MeasureRequest', requestId: 3, nodeId: 4, kind: 'Text', text: 'wrapped', fontSize: 16, maxWidth: 100, props: { lineHeight: 30 } });
  assert.equal(f.measures.length, 2);
  assert.ok(f.measures.every(options => options.lineHeight === 30));
  assert.equal(f.sent.at(-1).payload.height, 60);
});

test('diagnostics retain original stacks and collection failures do not suppress the legacy callback', () => {
  const { host } = fixture();
  const detail = { code:'EVENT_ERROR', message:'Error: original', stack:'Error: original\n    at onTap (pages/home.tsx:12:7)', errorName:'Error', buildId:'release-1' };
  let captured, legacy;
  host.onDiagnosticDetails = value => { captured=value; throw new Error('collector unavailable'); };
  host.onDiagnostic = (code,message) => { legacy={code,message}; };
  host.output({ type:'Diagnostic', ...detail });
  assert.deepEqual(captured,detail);
  assert.deepEqual(legacy,{code:detail.code,message:detail.message});
});

test('reader requests validate native node existence and await system accessibility events', async () => {
  const f = fixture();
  f.native.invokeView = (_renderer, node, method) => { assert.equal(node, 7); return method === 'accessibilityFocus' ? 'reader-target' : null; };
  for (const [index, method] of ['accessibilityFocus', 'accessibilityAnnounce'].entries()) {
    f.host.invoke({ requestId: index + 1, module: '__view', method, argument: JSON.stringify({ nodeId: 7, args: { message: '保存成功' } }) });
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.equal(f.accessibilityEvents[0].customId, 'reader-target');
  assert.equal(f.accessibilityEvents[0].type, 'requestFocusForAccessibility');
  assert.equal(f.accessibilityEvents[1].textAnnouncedForAccessibility, '保存成功');
  assert.equal(f.accessibilityEvents[1].bundleName, 'org.anseronui.demo');
  assert.equal(f.scopes.length, 2);
  assert.ok(f.sent.every(message => message.payload.ok));
  f.host.invoke({ requestId: 3, module: '__view', method: 'accessibilityAnnounce', argument: JSON.stringify({ nodeId: 7, args: { message: '' } }) });
  assert.equal(f.sent.at(-1).payload.ok, false);
  assert.equal(f.accessibilityEvents.length, 2);
  f.native.invokeView = () => { throw new Error('NODE_NOT_FOUND'); };
  f.host.invoke({ requestId: 4, module: '__view', method: 'accessibilityFocus', argument: JSON.stringify({ nodeId: 7 }) });
  assert.equal(f.sent.at(-1).payload.ok, false);
  assert.equal(f.accessibilityEvents.length, 2);
});

test('displaySync is one-shot, converts nanoseconds to ms and detaches on cancellation', () => {
  const { host, sent, clocks } = fixture();
  const request = { requestId: 1, module: 'AnseronUI.Frame', method: 'next', argument: 'null' };
  host.invoke(request);
  assert.equal(clocks[0].running, true);
  clocks[0].callback({timestamp: 16750000});
  assert.equal(clocks[0].running, false);
  assert.equal(clocks[0].callback, undefined);
  assert.equal(sent[0].payload.value, '16.75');
  assert.equal(host.cancellations.size, 0);
  host.invoke({...request, requestId: 2});
  const late = clocks[1].callback;
  host.cancellations.get(2)();
  assert.equal(clocks[1].running, false);
  assert.equal(clocks[1].callback, undefined);
  late({timestamp: 33500000});
  assert.equal(sent.length, 1);
});
