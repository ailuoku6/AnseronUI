// Source anchors bind the selected SDK boundary contracts to shipping code.
// They check operation order, not full C/Swift/Kotlin/ArkTS control flow.
const apple = (platform) => {
  const dir = 'render-' + platform.toLowerCase() + '/Sources/AnseronUIRender' + platform + '/';
  return [
    [
      platform,
      dir + platform + 'Host.swift',
      [
        ['public func destroy()', 'destroyed = true', 'cancelExtensions()'],
        [
          'private func cancelExtensions()',
          'let requests = extensionRequests; extensionRequests.removeAll()',
          'requests.values.forEach { $0() }',
        ],
        [
          'private func invokeExtension(',
          'extensionRequests[id] = {}',
          'self.extensionRequests.removeValue(forKey: id) != nil',
          'extensionRequests[id] = cancel ?? {}',
        ],
        ['case "CancelRequest":', 'extensionRequests.removeValue(forKey: id)?()'],
      ],
    ],
    [
      platform + ' bridge',
      dir + 'NativeCore.swift',
      [
        [
          'context = anseronui_open()',
          'anseronui_step(context, &bytes, &count)',
          'defer { anseronui_free(bytes) }',
          'anseronui_close(context)',
          'self.context = nil',
        ],
      ],
    ],
  ];
};
const contracts = [
  [
    'Core',
    'core/src/business-runtime.ts',
    [
      ['surface.modules.set(requestId, { owner, resolve, reject });'],
      ['surface.modules.delete(payload.requestId);'],
      [
        'private cleanupFrame(',
        'if (request.owner === slot)',
        'surface.modules.delete(requestId);',
        'this.emit(surface, { type: "CancelRequest", requestId });',
      ],
      ['private disposeSurface(', 'unregisterTimerScope(surface.timerScope);', 'surface.modules.clear();'],
    ],
  ],
  [
    'Web',
    'render-web/src/reference-host.ts',
    [
      ['this.requests.delete(requestId);'],
      [
        'async destroy()',
        'const cancellations = Array.from(this.requests.values()); this.requests.clear();',
        '...cancellations,',
      ],
      [
        'this.requests.set(payload.requestId, () => clearTimeout(timer));',
        'payload.type === "CancelRequest"',
        'this.requests.get(payload.requestId)?.();',
        'this.requests.delete(payload.requestId);',
      ],
    ],
  ],
  [
    'C',
    'core/native/transport.c',
    [
      ['anseronui_open(void)', 'calloc(1, sizeof(*ctx))', 'current = ctx;'],
      ['anseronui_step(', '*bytes = malloc(2);', '*bytes = malloc((size_t)count);'],
      [
        'int anseronui_close(',
        'anseronui_core_dispose();',
        'if (!anseronui_core_shutdown())',
        'current = NULL; free(ctx); return 1;',
        'void anseronui_free(void *bytes) { free(bytes); }',
      ],
    ],
  ],
  [
    'Android',
    'render-android/src/main/java/org/anseronui/render/AndroidHost.kt',
    [
      ['"CancelRequest" -> {', 'extensionRequests.remove(payload.getLong("requestId"))?.invoke()'],
      [
        'extensionRequests[id] = {}',
        'extensionRequests.remove(id) != null',
        'extensionRequests[id] = cancel ?: {}',
      ],
      [
        'private fun finish()',
        'val cancellations = extensionRequests.values.toList(); extensionRequests.clear()',
        'cancellations.forEach { cleanup(it) }',
      ],
    ],
  ],
  [
    'Android bridge',
    'render-android/src/main/cpp/transport_jni.c',
    [
      [
        'anseronui_open()',
        'anseronui_step(ctx, &bytes, &length)',
        'anseronui_free(bytes); return result;',
        'anseronui_close(ctx)',
      ],
    ],
  ],
  ...apple('IOS'),
  ...apple('MacOS'),
  [
    'HarmonyOS',
    'render-harmony/src/main/ets/HarmonyHost.ets',
    [
      [
        "case 'CancelRequest': this.cancel(p.requestId!);",
        'this.cancellations.set(id, () => { active = false; cancelOperation(); });',
      ],
      ['active = false; this.cancellations.delete(id);'],
      ['private cancel(id: number)', 'this.cancellations.delete(id); if (action) action();'],
      [
        'private finish()',
        'const cancellations = Array.from(this.cancellations.values()); this.cancellations.clear(); cancellations.forEach(action => cleanup(action));',
      ],
    ],
  ],
  [
    'HarmonyOS bridge',
    'render-harmony/src/main/cpp/bridge.cpp',
    [
      [
        'anseronui_open()',
        'anseronui_step(ctx,&bytes,&length)',
        'anseronui_free(bytes);',
        'anseronui_close(ctx)',
      ],
    ],
  ],
];

export function nativeOwnership(load) {
  return contracts.map(([name, relative, sequences], index) => {
    const file = 'packages/' + relative;
    const text = load(file).replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (s) => s.replace(/[^\n]/g, ' '));
    const anchors = sequences.map((parts) => {
      let offset = 0;
      return parts.map((part) => {
        const start = text.indexOf(part, offset);
        if (start < 0) throw Error(file + ' resource contract changed near ' + part);
        offset = start + part.length;
        return text.slice(0, start).split('\n').length;
      });
    });
    const token = index + 1;
    const bridge = name.endsWith('bridge') || name === 'C';
    // Model ownership of a successful step buffer separately from request settlement.
    const claim = bridge
      ? 'Ownership.handoff (some 0) [.move 0 ' + token + ', .close ' + token + '] = true := by decide'
      : '∀ first tail, Ownership.deliveredCount ⟨true,true,true⟩ true (first :: tail) = 1 := Ownership.retirement _ (by decide)';
    if (bridge) {
      const release = name === 'C' ? 'free(bytes);' : 'anseronui_free(bytes)';
      if (text.split(release).length !== 2) throw Error(file + ' resource contract changed near ' + release);
    }
    return { name, file, anchors, kind: bridge ? 'buffer' : 'request', claim };
  });
}
