# 原生扩展：Module、原生组件和 ref

AnseronUI 可以让共享 TSX 调用平台 API、挂载平台自定义视图，以及通过 ref 调用节点或函数组件公开的方法。注册表由每个宿主注入：iOS 使用 `IOSPlatformExtensions`，Android 使用 `AndroidPlatformExtensions`，Web 使用 `PlatformExtensions`。示例见 `examples/extensions/page.tsx`，演示 App 的「扩展」页使用同一份 TSX。

## 调用平台 Module

```tsx
import { Button, useServices } from 'anseronui/ui';

function ReadDevice() {
  const services = useServices();
  return <Button title="读取设备" onClick={async () => {
    try {
      const info = await services.invoke<{ platform: string; version: string }>(
        'device', 'info', { source: 'tsx' },
      );
      // 使用 info 更新业务状态。
    } catch (error) {
      // 未注册模块、原生执行失败和所属组件销毁都会拒绝 Promise。
    }
  }} />;
}
```

`useServices()` 绑定当前函数组件生命周期。组件卸载时，未完成请求被取消并拒绝；宿主丢弃取消后的迟到结果以及重复完成。原生处理器可以返回取消函数，用来停止网络、定位等底层任务。没有返回取消函数时，底层任务本身不会被强制停止。

所有通用模块调用都返回 Promise。Core 在独立执行线程上运行，宿主不支持同步返回模块调用结果，一次模块调用只能完成一次。持续事件使用 `services.subscribe()` 和宿主的 `subscriptions` 注册表，见[标准系统能力](native-services.md)。`http`、`timer`、`__view`、`router`、`events` 是框架保留模块名，不要注册同名模块。

模块名、方法名最大 128 字符；模块名匹配 `[A-Za-z_][A-Za-z0-9_.-]*`。参数和返回值通过 JSON 传输，只传字符串、有限数值、布尔值、null、数组和普通对象；不要传函数、原生对象、循环引用或 BigInt。未传参数时使用 null。协议字符串上限为 65,536 字符，iOS/Android 的扩展返回和事件编码另外限制为 65,536 UTF-8 字节；业务应将单次载荷控制在 64 KiB 以内。

### iOS 注册

```swift
let extensions = IOSPlatformExtensions(modules: [
    "device": { method, args, completion in
        guard method == "info" else {
            throw NativeExtensionError.unsupportedMethod(method)
        }
        completion(.success([
            "platform": "iOS", "version": UIDevice.current.systemVersion
        ]))
        return nil // 异步任务可返回取消闭包
    }
])
let content = AnseronUIRenderView(extensions: extensions)
content.load(page: "extensions")
```

处理器在主线程被调用，耗时工作应交给后台队列。completion 可从任意线程调用，宿主会排队将结果送回 Core。返回 JSON null 时使用 `NSNull()`。

### Android 注册

```kotlin
val extensions = AndroidPlatformExtensions(modules = mapOf(
    "device" to { method, _, complete ->
        require(method == "info") { "UNSUPPORTED_METHOD: $method" }
        complete(Result.success(JSONObject()
            .put("platform", "Android")
            .put("version", android.os.Build.VERSION.RELEASE)))
        null // 异步任务可返回取消 lambda
    }
))
val content = AnseronUIRenderView(context, extensions = extensions)
content.load("extensions")
```

处理器在主线程被调用，completion 可从任意线程调用。对象/数组优先使用 `JSONObject` / `JSONArray`，不要直接返回任意 Kotlin 数据类。

### Web 注册

```ts
const host = new BrowserHost(root, runtime, undefined, {
  modules: {
    device(method, args, signal) {
      if (method !== 'info') throw new Error('UNSUPPORTED_METHOD');
      return { platform: 'Web', version: navigator.userAgent };
    },
  },
});
```

Web 处理器可以直接返回 JSON 值或 Promise，`signal` 是取消用的 AbortSignal，可以传给 fetch。JS 参考宿主 `BrowserReferenceHost` 也接受同样的注册表。

## 将原生组件暴露给 TSX

```tsx
const PlatformSwitch = createNativeComponent<{ value: boolean }>('DemoSwitch');

function Example() {
  const [enabled, setEnabled] = useState(false);
  const control = useRef<NodeHandle | null>(null);
  return <PlatformSwitch
    ref={control}
    style={{ width: 100, height: 44 }}
    nativeProps={{ value: enabled }}
    onNativeEvent={event => {
      if (event.name === 'change') {
        setEnabled((event.data as { value: boolean }).value);
      }
    }}
  />;
}
```

也可以直接使用 `<NativeComponent name="DemoSwitch" ... />`。`nativeProps` 是传给原生的完整属性对象，`setProps` 应处理属性缺省和移除；更新属性时不要主动发出用户交互事件，否则容易形成受控组件回调循环。style、testID、通用触摸等公共属性由框架处理。自定义事件由工厂提供的 `emit(name, data)` 发回 TSX 的 `onNativeEvent`，事件回调本身不跨端序列化。自定义业务事件只送给当前节点，不参与触摸事件的捕获/冒泡。

每个平台以相同名字注册工厂，工厂为每个挂载节点创建独立实例：

| 平台 | 实例接口 | 属性更新 | 原生方法 | 销毁 |
| --- | --- | --- | --- | --- |
| iOS | `IOSNativeComponent`，提供 `UIView` | `setProps([String: Any])` | `invoke(method,args,completion)` | `dispose()` |
| Android | `AndroidNativeComponent`，提供 `View` | `setProps(JSONObject)` | `invoke(method,args,complete)` | `dispose()` |
| Web | `NativeViewInstance`，提供 HTMLElement | `setProps(props)` | `invoke(method,args)` | `dispose()` |

例如 iOS 注册 `components: ["DemoSwitch": { emit in DemoSwitch(emit: emit) }]`；Android 注册 `components = mapOf("DemoSwitch" to { context, emit -> DemoSwitch(context, emit) })`。完整可运行实现分别位于 `examples/native/ios/App.swift`、`examples/native/android/app/src/main/java/org/anseronui/demo/MainActivity.kt` 和 `examples/native/web/main.ts`。

原生实例默认是叶子节点。需要承载 TSX 子节点时，iOS/Android 返回 `contentView`，Web 返回 `content`；未提供容器却传入子节点会报错。布局由共享 Core 计算，当前不读取自定义原生视图的 intrinsic size，请给出明确尺寸或 flex 布局约束。原生 `dispose()` 应释放监听器、观察者、播放器等资源；卸载后迟到的事件不会发给新节点。

## 节点与组件 ref

`useRef<T>(initial)` 保存函数组件内跨渲染的可变引用，修改 current 不触发渲染。`createRef<T>()` 创建初值为 null 的引用，应在渲染函数外或稳定的存储位置创建。节点同时支持对象 ref 和 `(handle | null) => void` 回调 ref。

原生提交收到成功 ACK 后绑定 ref，在布局回调和 effect 之前可用；卸载或替换时置为 null。失败提交不会绑定新 ref。同一个存活节点的 NodeHandle 保持稳定，但不要跨卸载缓存它继续调用；旧句柄会以 `NODE_UNMOUNTED` 拒绝，正在等待的节点请求也会取消。

| NodeHandle 方法 | 用途 |
| --- | --- |
| `nodeId` | 当前节点 ID，只在所属宿主/页面生命周期内有意义 |
| `measure()` | 返回相对渲染根的 `{ x, y, width, height }` |
| `focus()` / `blur()` | 内置 TextInput 聚焦/失焦；自定义组件可实现同名方法 |
| `scrollTo(x, y, animated?)` | 内置 ScrollView 滚动；各平台受原生滚动轴限制 |
| `animate(style, options?)` / `cancelAnimation()` | 属性动画与取消，详见[动画](../ui/animations.md) |
| `invoke<T>(method, args?)` | 调用自定义原生组件实例的方法，返回 Promise<T> |

ref 返回的是跨端句柄，不是 UIView、Android View 或 DOM 对象。所有命令通过框架发往宿主；`measure` 是保留通用方法。函数组件通过普通 ref prop 配合 `useImperativeHandle` 暴露业务接口：

```tsx
interface EditorHandle { focus(): Promise<void> }

function Editor(props: { ref?: RefTarget<EditorHandle> }) {
  const input = useRef<NodeHandle | null>(null);
  useImperativeHandle(props.ref, () => ({
    focus: async () => { await input.current?.focus(); },
  }), []);
  return <TextInput ref={input} value="" onChangeText={() => {}} />;
}
```

`useImperativeHandle` 在提交后的 effect 阶段绑定，依赖改变时重建，卸载时清空；依赖语义与 `useEffect` 一致。没有自动暴露函数组件内部实例，也不需要 React 的 forwardRef。

## 验证入口

`npm run test:framework` 覆盖协议、ref 提交时序、模块成功/失败、取消及组件公开句柄。`npm run test:core:native` 和 `npm run test:core:wasm` 包含扩展页的真实 AOT 协议验证。Linux/macOS 安装 Playwright WebKit 后可执行 `node scripts/test-web-extensions.mjs`，用 WebKit 验证 Web 参考宿主和 DOM 扩展。iOS 的 `testNativeExtensions` 与 Android 的同名 instrumentation 测试验证真实平台控件、属性、回调及 ref。

## 通过 npm 分发与自动注册

通过 `anseronui create` 生成的独立 App 支持 npm 原生插件。在包的 `package.json` 中声明 `anseronui.schemaVersion`、共享 TS 入口和目标平台实现。新包建议使用版本 3，兼容旧包的版本 1 和 2。应用将包安装到 `dependencies` 后，运行 `npm run setup` 并重新构建目标端。CLI 扫描生产依赖，生成 `.anseronui/plugins/` 下的注册表和构建配置。自定义宿主需保留注册表接入。

| 开发目标 | 可打包安装的示例 |
| --- | --- |
| 用 TSX 封装原生控件，传递属性、监听事件、通过 ref 读取状态 | [原生开关](../../../examples/native-switch/README.md) |
| 调用原生模块，并导出使用它的组件和页面 | [设备信息](../../../examples/native-plugin/README.md) |
| 只发布共享 TSX 组件和页面 | [计数器](../../../examples/ui-package/README.md) |

例如，开关包在 TSX 中调用 `createNativeComponent('Example.Switch')`，各端使用同名工厂创建控件。应用只需导入 `NativeSwitch`，传入 `value` 和 `onValueChange`。包内负责将 `change` 事件转换为布尔值、通过 `ref` 公开 `getValue()`，并在卸载时释放监听器。每个原生插件都必须提供当前构建目标的实现。

## 发布 TSX 组件和页面

一个 npm 包可以同时提供原生模块、原生控件、Hook、TSX 组件和页面。含原生能力的包沿用上面的插件清单，在共享的 `.ts` 入口导出组件即可。独立 App 的构建器会把入口目录及其子目录的 TS 和 TSX 源码加入编译。平台工厂只注册自定义能力，内置组件（如 `AnseronUI.Canvas`）由宿主提供，多个插件不能注册同名自定义组件。

如果包只使用 AnseronUI 的跨端 API，可以声明 `kind: "ui"`。这种包无需原生工厂，不能同时声明平台字段。以下为包的 `package.json` 示例。

```json
{
  "name": "@acme/account-ui",
  "version": "1.0.0",
  "type": "module",
  "files": ["src"],
  "exports": { ".": "./src/index.ts" },
  "peerDependencies": { "anseronui": "^0.4.0" },
  "anseronui": {
    "schemaVersion": 3,
    "kind": "ui",
    "typescript": "src/index.ts"
  }
}
```

从 AnseronUI 0.4.0 起支持 `kind: "ui"`。上面的第三方包假设已验证 0.4.x，发布自己的包时请按实际支持的版本填写 `peerDependencies`。仓库内的三个示例与框架一起测试，只声明所需功能的最低版本。

在 `src/index.ts` 中导出 `src/account.tsx` 里的组件。包内相对引用使用 `.js` 后缀，应用从包名导入。随包发布源码，遵循 [TypeScript 编译限制](../../reference/typescript.md)。

```ts
export { AccountCard, AccountScreen } from './account.js';
```

应用在生产依赖安装包后，运行 `npm run setup`。已有页面可直接使用 `<AccountCard />`。复用整页时，在应用的 `src/pages/account.tsx` 中注册页面。

```tsx
import { definePage } from 'anseronui/ui';
import { AccountScreen } from '@acme/account-ui';

export const accountPage = definePage('account', AccountScreen);
```

在应用的 `anseronui.config.json` 的 `pages` 中增加 `{"name":"account","source":"src/pages/account.tsx","export":"accountPage"}`。路由由 App 选择，安装包不会自动添加页面。运行 `npm run check`、`npm run typecheck` 并重新构建目标端。原生端要验证 AOT 产物和真实平台行为。

## macOS AppKit 插件

macOS 平台使用插件清单 `schemaVersion: 2`，新增 `macos: { sources: ["macos"], factory: "MyMacPlugin", frameworks: ["AppKit"] }`。新 SDK 同时支持旧 schema 1，但旧插件不自动获得 macOS 支持。`MacOSPlatformExtensions` 和 `MacOSNativeComponent` 使用 AppKit NSView；Foundation 业务服务可以与 iOS 共用，UIKit 组件和工厂需要单独实现。

参考 [macOS Renderer](../../../packages/render-macos/README.md) 与 `examples/native-plugin/macos/DevicePlugin.swift`。

标准 HTTP、存储、设备信息、权限、定位、分享、文件传输等无需自行注册，见[标准系统能力与用例](native-services.md)。标准方法由框架实现优先处理，自定义扩展请使用自己的命名空间。

## HarmonyOS 插件

插件 schemaVersion:3 可声明 harmony: { sources:["harmony"], permissions:["ohos.permission.ACCESS_BLUETOOTH"] }。C++ 源码包含 extensions.h，在动态库初始化注册 registerComponent / registerModule；回调在 ArkUI 主线程执行。NativeComponent 返回 node、可选 content、setProps、invoke 和 dispose。setProps 接收完整 JSON 文本；Emit 发送 {"name":"change","data":{...}} 的 JSON，invoke 返回 JSON 兼容 NAPI 值或 Promise。

用 addNodeEventReceiver 绑定自有控件事件，勿替换全局 registerNodeEventReceiver；销毁时注销所有回调。框架隔离插件 userData 与自己的 Node，并丢弃卸载后迟到 Emit。异步原生回调必须先切回 ArkUI 主线程。组件需支持内容时返回 content，空 content 为叶子。

仓库 examples/native/harmony/DemoExtensions.cpp 提供可运行 DemoSwitch 与 device.info；独立 App 不会自动包含此示例。真实属性更新、ref.toggle、change 事件与 Module 已纳入 test:harmony:device。
