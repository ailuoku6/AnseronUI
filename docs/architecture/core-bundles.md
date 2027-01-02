# 页面、独立 Core 与业务包构建

原生目标和可选 Wasm 目标使用 **Framework Core + Business Bundle** 两份独立编译产物。同一个应用配置的所有页面进入一个业务包，页面变化不会重新编译未变化的 Framework Core。原生宿主最终仍需要重新链接、打包；这不是运行中的业务热更新。

## 编译边界

```text
布局 / Flexily / 测量规划 / 渲染差分       页面 TSX / UI API / 业务执行 SDK
                  ↓ scriptc                         ↓ scriptc
          Framework Core                       Business Bundle
                  ↕          版本化 JSON 消息          ↕
                  平台组合适配器 → UIKit / Android View / DOM
```

| 层 | 所有权与职责 |
| --- | --- |
| Framework Core | Flex 布局、文本测量查询、frame 校验、节点/属性/事件绑定差分；入口不导入任何业务页面 |
| Business Bundle | 所有登记页面、组件求值、Hooks 状态、Context、effect/ref、事件闭包、模块请求、页面生命周期和计时器回调 |
| 业务执行 SDK | `business-runtime.ts` 和 UI API 等随业务编译的运行时胶水；由于泛型状态和闭包与业务类型相连，这部分明确保留在业务侧 |
| 平台宿主 | 两边调度、平台视图与文本测量、网络、系统计时器、路由和原生扩展 |

这里的“独立 Core”不是把全部框架 TypeScript 都移进一个库。稳定的数据计算内核可以预编译复用；业务 SDK 则随业务包编译。业务源码变化时，Framework Core 的 archive/Wasm 内容和修改时间均应保持不变。

Web 使用 `packages/core/src/runtime.ts` 的 `ReferenceRuntime`，在 JavaScript 中同步调用同一内核。Vite 将配置中的页面、业务 SDK 和布局内核打包到 `dist/web`，不经过 scriptc，也不下载 Wasm。原生和 Wasm 使用 `BusinessRuntime`，由宿主搬运消息，不跨库传递函数、TS 对象或内存指针。

## 版本化消息与生命周期

内部 ABI 为 `CORE_ABI_VERSION = 3`，定义在 [contracts.ts](../../packages/core/src/contracts.ts)。业务侧按 Hook owner 定位需要求值的组件，保留干净组件的输出。编译器为可证明安全的宿主子树生成静态模板和动态槽；不能证明安全的代码保留普通组件求值。业务继续使用现有 TSX、Hooks、Context 和 ref。

`BeginRender` 只发送节点创建、字段 patch、变化的子列表和删除。Framework Core 保留节点图和布局树，返回 `Prepared`、必要测量请求和变化的 frame。测量通过 `ContinueRender` 续传；同一事务跨轮收集 frame 候选，在最终几何稳定后生成命令。绘制属性变化不触发布局。

宿主应用完整 Commit 并返回 `CommitAck` 后，业务请求 `FinalizeRender`。Core 确认 `Finalized` 后，业务才发布状态、事件闭包、effect 和 ref。`AbortRender` 丢弃未提交修改。请求重传使用同一事务标识，冲突请求被拒绝。完整树 `Render` 入口用于参考验证，不是普通更新路径。

`ReleaseSurface` / `SurfaceReleased` 消息释放指定 surface/generation 的持久化布局状态；旧 generation 的释放不会删除较新布局树。Framework 额外导出 `dispose()`，由 Native 组合适配器和 Wasm adapter 在实例关闭时调用。ReferenceRuntime 为每个实例持有独立 LayoutKernel；单次探针函数 `render()` 保持计算后释放的行为。

外部宿主协议为 major 2 / minor 0。`PatchProps` 使用显式 `set` / `unset`，受控输入的 `value` / `inputRevision` 成对更新。大事务通过 `CommitBegin` / `CommitChunk` / `CommitEnd` 缓冲完整命令，再进行拓扑检查和视图提交。内部消息也使用有界分片。Framework Core、Business Bundle 和宿主必须使用匹配的 ABI 与协议。

提交失败后，`ResetSurface` / `ResetAck` 建立恢复屏障，拒绝旧事务。恢复保留组件状态和 ref 容器，重建物理节点、effect 和 ref 资源。旧节点 handle 失效；业务 effect 应允许资源重新建立。

- 两份产物启动时核对 ABI 版本；不兼容时拒绝启动。
- 请求和结果按宿主循环串行交换，进入另一库前前一调用已经返回，不通过同步 Hook 回调重入库。
- 跨库字节只在其所有者规定的有效期内读取，接收方复制/解析；两个运行时不共享引用计数和分配器。
- 原生 profile 使用 `localize_runtime` 隔离符号，`instance_per_thread` 隔离 owner thread 的状态。
- 可选 Wasm 适配器为两份 Wasm 分别创建 instance 和 memory。`WasmRuntime` 负责两个运行时的初始化、消息搬运和销毁。
- effect、ref 和业务状态在 Renderer ACK 与 Core Finalize 确认后发布；旧 generation 的回复不会写入新页面。

业务包可包含多个页面。路由切换只是创建/销毁运行时状态，并不会编译，也不意味着每页有一份 Framework Core。

## 构建与产物

构建命令：

```sh
npm run build:ios
npm run build:android
npm run build:web
# 仅编译和链接 Core/业务产物，不构建应用壳
npm run build:core:native
npm run build:core:ios
npm run build:core:wasm
# 单独预编译可复用内核；target 可为 native/ios-simulator/ios-device/android/harmony/wasm/linux-x64/windows-x64
npm run build:framework -- ios-simulator
# 要求对应内核缓存已存在且有效，只编译业务、链接组合产物
npm run build:business -- ios-simulator
```

构建器分别检查两份源码指纹、目标平台、ABI 和产物 SHA-256：有效时输出 `Reusing framework` / `Reusing business`；缺失、被修改或输入变化时只编译受影响部分。

Linux x64 与 Windows x64 Core 目标可分别用 `npm run build:core:linux` 和 `npm run build:core:windows` 构建。它们只生成静态 Core 归档。完整应用构建命令 `npm run build:linux` 会链接 GTK 4 宿主，`npm run build:windows` 会链接 Core DLL 并发布 WinUI 3 宿主。GTK 依赖 CMake、GTK 4 和 JSON-GLib。Windows 依赖 x64 Windows、Zig、.NET 8 和 Windows App SDK。

| 路径 | 内容 |
| --- | --- |
| `.verification/framework-<target>/entry.lib.a` | 独立 Framework Core 原生静态库 |
| `.verification/business-<target>/entry.lib.a` | 独立业务原生静态库 |
| `.verification/core-<target>/entry.lib.a` | 两库及组合适配器的最终链接归档，保留现有宿主链接路径 |
| `.verification/framework-wasm/entry.wasm` | 独立 Framework Core Wasm |
| `.verification/business-wasm/entry.wasm` | 独立业务 Wasm |
| 可选 Wasm 的 public/`framework.wasm` | Framework Core 部署副本 |
| 可选 Wasm 的 public/`core.wasm` | 业务包部署副本 |
| `core.manifest.json` | `split-v1` 清单，包含两份输入指纹、产物哈希、ABI 与页面信息 |

iOS/Android 现有 `AnseronUIRenderView` 和 transport 接口无需更换。可选 Wasm 适配器的 `WasmRuntime.load('/core.wasm')` 默认从同目录加载 `framework.wasm`；不同部署位置可显式传第二个 URL。传入二进制时必须提供两份字节：

```ts
const runtime = await WasmRuntime.load(businessBytes, frameworkBytes);
```

### 什么变化会重编

| 变化 | Framework Core | Business Bundle |
| --- | --- | --- |
| 页面 TS/TSX、页面清单或业务配置 | 复用 | 重编 |
| 内核布局/差分实现 | 重编 | ABI 不变时复用 |
| UI SDK、协议/内部 ABI、编译配置或编译补丁 | 按输入指纹失效 | 按输入指纹失效 |
| 只改 Swift/Kotlin Renderer | 复用 | 复用 |

构建失败或构建期间源码变化不会留下有效的新清单。最终链接和资源复制仍要执行，应用才会用上当前配置的业务包。缓存是本机编译结果。`npx anseronui create` 创建的应用把 staging 和缓存放在自己的 `.anseronui/sdk`，同一应用内的构建会加锁。`--local-framework` 创建的应用与框架仓库共享缓存，这些应用要串行构建。Core、JNI 库和宿主产物保存在各自工程。

## 当前边界

- 原生业务需经过 scriptc AOT。Web TSX 由 Vite 编译为 JavaScript；跨端共享页面仍需满足原生编译约束。
- 没有动态替换运行中业务包、下载热更新或任意 TS 解释器。
- 数据边界会增加 JSON 序列化和复制成本；当前以正确性、所有权清晰及构建复用为优先，尚未承诺性能收益。
- ABI 升级需要同时更新内核、业务 SDK 和组合适配器；不同 CPU/平台仍各自构建。

源码入口：[内核](../../packages/core/src/kernel.ts)、[业务执行 SDK](../../packages/core/src/business-runtime.ts)、[原生组合适配器](../../packages/core/native/split_bridge.c)、[双 Wasm 适配器](../../packages/render-web/src/wasm-runtime.ts)、[构建](../../scripts/build-core.mjs)、[指纹](../../scripts/core-inputs.mjs)。
