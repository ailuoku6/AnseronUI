# 自动测试

[Tests 工作流](../../.github/workflows/tests.yml) 在分支 push、pull request、非发布 tag push 和手动运行时触发，不设置路径或分支过滤。`v*` 发布 tag 由 [Publish 工作流](../../.github/workflows/publish.yml) 调用同一套测试，通过后才发布。每个发布 tag 只启动一轮测试。共享测试、AOT 和平台测试在独立 checkout 中执行。

## 本地入口

先按[框架开发](framework-development.md#开发环境与依赖)安装依赖。快速检查运行 `npm test`。查看所有套件运行 `npm run test:ci -- --list`。

| 命令 | 执行内容 | 环境 |
| --- | --- | --- |
| `npm test` | 类型、框架/协议/编译器、构建工具、CLI/插件/图标、DevTools、Harmony OS adapter、布局上游、npm 包、变异测试 | Node 24+、Python 3、C++ 工具链 |
| `npm run test:ci -- consumer` | 候选包独立安装、旧项目升级、编译器安装、类型检查、流程模拟、Lean 证明、WebKit 交互 | Node 24+、npm 网络、Lean 4.33.1、WebKit、Linux 或 macOS |
| `npm run test:ci -- formal` | AST 生成、协议和运行时定理、TSX、业务和资源证明、独立无设备回放 | Lean 4.33.1 和 Lake |
| `npm run test:ci -- layout` | 布局上游差分、Native library、WASI | C/C++、Zig、首次运行需网络 |
| `npm run test:ci -- native` | 当前 Native Core、五类示例协议、错误堆栈、细粒度更新预算 | C/C++ 工具链 |
| `npm run test:ci -- desktop-core` | Linux x64 glibc 2.34 和 Windows x64 GNU Core 归档的交叉编译与 C transport 链接 | Node 24+、Zig |
| `npm run test:ci -- desktop-linux-app` | Ubuntu 上编译 GTK 4 宿主，并通过 Xvfb 打开 Core 页面、应用首个提交 | Node 24+、Zig、CMake、GTK 4、JSON-GLib、Xvfb |
| `npm run test:ci -- desktop-windows-app` | Windows 2022 上构建 WinUI 3 宿主和 Core DLL，在 UI runner 中运行点击驱动的页面更新 | Windows 2022 runner、Node 24+、Zig、.NET 8、Windows App SDK |
| `npm run test:ci -- wasm` | 当前 Wasm Core、五类示例协议、DevTools、细粒度更新预算 | Zig |
| `npm run test:ci -- web` | JS Web 生产构建、10 个 Playwright WebKit 套件 | Linux / macOS、Playwright WebKit 及系统依赖 |
| `npm run test:ci -- ios-linux` / `macos-linux` | 生产 Swift 协议测试和 Canvas 像素断言 | Ubuntu 24.04、Swift、C 编译器、libcairo2-dev |
| `npm run test:ci -- ios` | macOS 专属 CLI 路径、原生图标编译、当前 AOT 构建、UIKit transport 测试、XCUITest | Apple Silicon Mac、Xcode、已安装 iPhone simulator runtime |
| `npm run test:ci -- macos` | 当前 AOT/AppKit 集成、Renderer 回归、DevTools 截图 | Apple Silicon macOS 15+、Xcode、图形会话 |
| `npm run test:ci -- android-build` | 原生图标资源编译、当前 arm64 APK、instrumentation APK | JDK 17、SDK 35、NDK、Zig |
| `npm run test:ci -- android` | 当前 AOT 构建、全部 instrumentation 用例 | 上述工具与已连接 arm64-v8a / x86_64 设备或模拟器；x86_64 需要 LLVM 22+ |
| `npm run test:ci -- openharmony` | ARM64 HAP 构建、安装、ArkUI 交互与截图像素验证 | Linux x86_64、OpenHarmony API 23 SDK、QEMU、Oniro ARM64 模拟器 |
| `npm run test:ci -- harmony` | smoke 和主示例的构建、安装、UI 验收 | 已配置 DevEco 工具的主机、API 21 SDK、LLVM、已连接模拟器/已签名设备 |

在仓库根目录运行 `npm ci` 安装锁定的 npm 依赖。当前验证器为 `ts2lean@0.6.0`。运行 `npm run test:ci -- consumer` 检查新建和升级场景。正式发布验收时请清除 `TS2LEAN_TARBALL`，确保使用注册表版本。

联调本地构建时可运行 `TS2LEAN_TARBALL=/absolute/path/to/ts2lean.tgz npm run test:ci -- consumer`。测试会核对本地归档的完整性和 SDK 实际加载路径，结果单独保存在 `.verification/tests/consumer/local-release/`，不能用于正式发布。

Web 测试首次运行前执行 `npx playwright install --with-deps webkit`，安装锁定版本的浏览器和 Linux 系统库。测试使用无头 WebKit 和本地 HTTP 资源服务，无需 Xcode 或桌面会话。

Web 套件使用 JS 运行时，覆盖计时器、无障碍示例、虚拟列表和文本测量，无需 AOT 编译器或 Zig。其他平台套件自动准备编译器。Core 的输出目录共享，因此同一 checkout 内串行运行套件。`native` 和 `wasm` 最后构建专用性能 fixture；后续平台测试会重新构建主配置。

`desktop-core` 在 Ubuntu 上交叉编译 Linux x64 与 Windows x64 Core，并链接 C transport 生命周期探针。`desktop-windows-app` 在 Windows 2022 runner 上构建 WinUI 3 宿主和 Core DLL，在交互桌面会话中启动页面，注入 tap 并验证 Core 更新后的第二次提交。`desktop-linux-app` 在 Ubuntu 上编译 GTK 4 宿主，并通过 Xvfb 启动当前 checkout 的 Core 页面，注入 tap 并验证更新后的第二次提交。两端目前覆盖基础 View、Text、TextInput、frame、tap、input 和文本测量。完整控件样式、图片/视频以及系统服务适配仍待实现。

iOS 自动选择可用 iPhone。用 `IOS_SIMULATOR_UDID` 指定设备。Android 用 `ANDROID_SERIAL`；只有一个设备时自动选择。HarmonyOS 用 `HARMONY_DEVICE`。Android 支持 `arm64-v8a` 和 `x86_64`。设备测试自动选择目标 ABI；`ANSERONUI_ANDROID_ABI` 可指定架构。只构建时默认 `arm64-v8a`。x86_64 的异步 AOT 需要 LLVM 22+：Linux 默认使用 `clang-22`，macOS 默认使用 Homebrew LLVM。自定义路径设置 `ANSERONUI_ANDROID_LLVM_CLANG`。CI 自动安装 LLVM 22。

iOS、Android、macOS 自动提供端口 5174 的 HTTP fixture。端口被占用时立即失败。Android 自动设置和释放 `adb reverse`。每条命令有超时；失败返回非零退出码。`.verification/tests/<suite>/` 保存逐步日志与 `results.json`，未执行步骤记录为 `not-run`。

iOS 默认 suite 不编译 benchmark。使用 `npm run test:ci -- ios --benchmark-virtual-list` 显式编译并运行虚拟列表 FPS/帧时间/RSS 采样；相同参数会传给 app 构建与 XCTest 编译。两种模式均检查 app 的 Mach-O 符号，防止复用 DerivedData 时误包含或遗漏采集器。该参数仅用于本机 Xcode 性能套件。

Harmony 虚拟列表专项使用真实 ArkUI 布局坐标检查反向滚动、惯性补偿、可见区域空白、头插和展开/收起。设备 suite 自动启用诊断并执行专项。单独运行：

```sh
ANSERONUI_SCROLL_TRACE=1 node scripts/anseronui.mjs build harmony --config anseronui.config.json
node scripts/anseronui.mjs run harmony --no-build --config anseronui.config.json --device <hdc-target>
npm run test:harmony:virtual-list -- <hdc-target>
```

`.verification/harmony/virtual-list/` 保存布局 JSON、逐帧日志和 `results.json`。缺少逐帧样本、可见行额外位移超过 1 vp、视口空白超过 1 vp，或行高补偿中断惯性时，专项失败。诊断仅在设置此变量的 Debug 原生构建中启用。

## GitHub runner

Tests、发布前验证和[手动性能测试](../../.github/workflows/platform-benchmarks.yml)均在 Linux 上调度。共享测试、布局、Native Core、Wasm、WebKit 和 Android 使用 GitHub 托管的 Ubuntu。Android 每次使用 KVM 启动 API 35 x86_64 模拟器。

Apple 必跑项包含 `ios-linux`、`macos-linux` 和[两项原生渲染检查](linux-apple-ci-experiment.md)。Ubuntu x64 从本次提交交叉编译应用。iDroid 在 Ubuntu ARM64 运行 UIKit，Embercore 在 Ubuntu x64 运行 Intel AppKit。两端均要求应用内位图、系统截图和更新耗时样本通过验证。手动性能测试统计 PatchProps 与同步布局的耗时，详见[指标边界](../diagnostics/performance.md#三端-github-actions-结果包)。

本地 `ios` 和 `macos` 套件仍覆盖完整 AOT 集成、XCUITest、拖拽、文本测量和 DevTools 等额外场景。下方功能覆盖表包含这些本机套件，CI 的原生截图检查只验证指定场景。

[OpenHarmony 渲染测试](#linux-上的-openharmony-渲染测试)每次都在 GitHub 托管的 Ubuntu 上运行。只有可选的商业 HarmonyOS 设备测试需要自托管 runner。

| 平台 | Runner 标签 | 工具与设备 | 仓库 Actions 变量 |
| --- | --- | --- | --- |
| HarmonyOS | `self-hosted`, `Linux`, `X64`, `anseronui-harmony` | Node 24、Python、Zig、DevEco 工具、API 21 SDK、LLVM、JDK、已连接设备 | `ANSERONUI_HARMONY_LINUX_CI=true` |

按[设备 runner 接入](device-runners.md)安装工具、启动模拟器、注册 runner、设置进程环境并验证首轮运行，再开启表中的变量。

HarmonyOS runner 进程需能读取工具环境。Linux 上需设置 `JAVA_HOME`、`HARMONY_HDC`、`DEVECO_STUDIO_HOME`、`DEVECO_SDK_HOME`、`HARMONY_NATIVE_SDK`、`HARMONY_LLVM_CLANG`。设备序列号通过 runner 的 `HARMONY_DEVICE` 环境变量设置。

HarmonyOS 设备任务在启用后于 push 和手动运行时执行，并串行使用设备。未启用或处于 PR 时，该任务可跳过，summary 会记录跳过状态。`Full test gate` 要求全部必跑任务成功；任一任务失败或取消均会失败，包括已启用的 HarmonyOS 测试。允许跳过不代表该平台已完成设备验证。

在分支保护中将 `Full test gate` 设为 required check，才能阻止测试失败的合并。工作流本身不会修改分支保护。

## 功能覆盖与边界

| 功能 | 自动验证层 |
| --- | --- |
| 协议身份/序号、提交分块/事务、树拓扑、属性 patch | `test:framework` 的 protocol/Core；各端 renderer 集成 |
| TSX lowering、JSX ABI、模板、组合组件、Hook、细粒度更新 | UI/compiler/Core 单测；reducer 顺序与 memo/callback 缓存；Native/Wasm fixture 的固定工作量与消息预算 |
| 基础组件、Button、富文本、输入、ref、触摸/滚动 | Core；WebKit；iOS/Android/macOS renderer；Harmony smoke/demo |
| Flex 布局、测量、样式、主题、图片来源 | 布局上游/差分/Native/Wasm；WebKit 与各端 renderer |
| 虚拟列表、深处窗口、头插锚点 | Core、WebKit JS、原生 renderer 与 Harmony demo |
| 动画、帧时钟、取消/销毁 | Core 协议；WebKit；iOS/Android/macOS；Harmony adapter |
| 路由、参数、保活、返回、可见性、内存回收 | Core/Web router；各端宿主与设备测试 |
| Promise/计时器、HTTP、取消与迟到回调 | Core；Native/Wasm；HTTP fixture 与原生页面 |
| 自定义 Module、NativeComponent、事件和 ref | Core；Native/Wasm；WebKit；原生设备示例 |
| 70 个公共服务方法（含 9 类订阅）、错误码、实例隔离与卸载 | 61 个请求的逐项参数/结果/错误契约；9 类订阅回调与取消；Core 生命周期回归；Web/原生宿主集成 |
| 存储/安全存储、权限、通知/后台、文件/传输、定位、蓝牙/NFC | 公共契约；Web/Harmony OS adapter；部分原生服务集成。硬件和系统授权边界见下文 |
| 图片/视频、首帧、进度、暂停/恢复与释放 | WebKit；iOS/Android/macOS 集成；Harmony smoke/demo |
| 无障碍语义/动作、清理、输入法状态 | Core/WebKit；原生 renderer 专项回归 |
| DevTools 日志/树/远程编辑/截图 | Node 单测、AOT Wasm、macOS 原生截图 |
| CLI、插件、图标、打包/创建/构建输入 | tooling/build/package 单测；各端实际构建 |

`test:build` 中的 `scripts/feature-coverage.test.mjs` 解析 TypeScript 声明，核对全部 NativeServices 路径、UI 函数、NodeHandle 方法、HostTag 和浏览器套件注册。新增公共服务方法未补充可执行契约时，测试失败。UI 入口检查确认存在实际调用或 JSX 挂载，不能证明该入口的每个分支都已验证。

这些测试覆盖公共契约及已有平台回归路径。表中的入口不等于每个 OS API 都有真机成功路径断言。BLE 外设、NFC 标签、真实相机/麦克风、推送 token/投递、系统后台调度、辅助技术读屏和系统 IME 仍需专用硬件与系统授权验收。模拟结果、能力返回 unsupported、权限拒绝或仅 APK 构建不能作为这些成功路径的证据。Web 自动浏览器范围为 WebKit，其他浏览器需另加 runner。

Harmony 验收报告中的 `blocked` 会使全量设备套件失败，避免把系统配额/授权阻塞计为通过。不能用 `continue-on-error` 隐藏功能失败。

新增回归优先放在所属包的 `test/` 或原生测试 target 中。新增 JS 浏览器入口须加入 `scripts/testing/suites.mjs` 的 `browserSuites`。可选 Wasm 浏览器入口登记在 `wasmBrowserSuites`，先执行 `npm run build:core:wasm`，再用 `node scripts/test-web-extensions.mjs <入口>` 手动运行。新增独立测试脚本须加入 suite；先用本地 suite 验证，再确认 Actions 中存在对应日志。


## Linux 上的 OpenHarmony 渲染测试

`Tests` 在分支 push、非发布 tag push、PR、手动运行和 `Publish` 发布前验证时都调用 [OpenHarmony Linux](../../.github/workflows/openharmony.yml)。`openharmony` 任务使用 GitHub 托管的 `ubuntu-24.04`，无需配置 `ANSERONUI_HARMONY_LINUX_CI`。任务失败、取消、跳过或缺少结果都会阻止 `Full test gate` 通过，发布流程也会停止。

`npm run test:ci -- openharmony` 从当前 checkout 编译 Harmony smoke TSX、AOT Core 和生产 C++/ArkTS renderer，离线测试签名后安装到 Oniro OpenHarmony 模拟器。检查初始布局、原生点击后计数文本及其截图区域的像素变化、受控输入、路由参数和返回后的状态保留，并保存布局与截图。只有构建和模拟器上的渲染检查全部成功，任务才会通过。

- 使用 OpenHarmony 6.1 API 23 SDK 构建 ARM64 HAP，最低 API 21。在 Oniro `v7.0.7`、OpenHarmony API 26 ARM64 guest 中执行。
- Ubuntu x86_64 通过 QEMU TCG 模拟 ARM64，冷启动最长等待 30 分钟。此路径不用于评估真机性能。
- 模拟器下载地址与 SHA-256 固定。缓存仅保存校验后的 ZIP，每次重新解压 guest。Oniro CLI 从固定 Git commit 构建。SDK 安装器验证官方归档校验和。
- 工作流在 OpenHarmony 任务内设置 `ANSERONUI_OPENHARMONY_CI=1`，要求使用 API 23 SDK。原有 HarmonyOS 构建仍要求 API 21。测试使用 `.verification/openharmony/app/` 独立项目，不改写应用模板或真机示例。
- Linux 前置工具包括 Node 24、JDK 17、LLVM 22、QEMU ARM64、python3-pil、Oniro CLI 与 OpenHarmony SDK。工作流负责安装。自备环境还需配置 `HARMONY_NATIVE_SDK`、`OHOS_BASE_SDK_HOME`、`HARMONY_HDC`、`HARMONY_HVIGOR`、`HARMONY_OHPM`、`HARMONY_NODE_HOME` 和 `HARMONY_LLVM_CLANG`，具体路径见工作流。

`.verification/tests/openharmony/results.json` 记录套件步骤，`.verification/openharmony/renderer.json` 记录实际交互检查，`emulator.json` 记录 guest 信息。`test-openharmony-linux` 只上传报告、布局、截图和日志，排除 SDK、系统镜像、签名密钥及生成工程。

OpenHarmony 6.1 SDK 缺少 ShareKit，生成测试工程时一同移除分享能力声明与调用代码，保留其他系统服务实现。OpenHarmony 结果覆盖其开源系统上的 ArkUI renderer。商业 HarmonyOS 专属服务、授权配额、相机、蓝牙、NFC、真机 GPU 行为和性能仍需对应系统或设备验收，报告单列未覆盖范围。

## 失败报告

Actions 上传 `test-*` artifacts。另有 `idroid-ios` 和 `embercore-macos`，包含截图、像素检查结果和 `benchmark.json`。Web 失败时包含截图、浏览器日志和 Playwright trace；Android 包含 KVM 诊断日志与 HTML/XML instrumentation 结果；Harmony 包含布局 JSON、截图和验收结果。Android 在构建前验证 KVM，设备缺失、权限错误、虚拟机创建失败和模拟器加速检查结果写入 `.verification/android-kvm.log`。每个 suite 的步骤状态也写入 Actions summary。下载失败任务的 artifact，从首个 `failed` 步骤开始排查。

## 组件契约与协议证明

[共享页面](../../examples/components/contracts.tsx) 通过一次点击触发 12 个组件的状态变化。[扩展页](../../examples/extensions/page.tsx) 另行验证 Canvas 连续两帧及绘制请求完成。[契约清单](../../scripts/agent/contracts.mjs) 定义各项观察目标。各端测试检查布局、文本、禁用状态、受控输入、滚动偏移、图像加载和第 90 行的挂载等。视频只检查挂载，日期选择器检查程序更新没有触发用户回调。它们仍需配合媒体和日期专项测试。

每端在同一个场景中批量验收这些断言。一次失败可能导致该端整组缺少通过证据。每项标识必须恰好出现一次。运行前后源码摘要不一致、整套测试失败、缺项或重复均无法通过严格汇总。报告保存在 `.verification/contracts/report.json`。Native 和 Wasm 套件还用相同的计数器输入比较 JS 参考实现的初始及更新节点、布局和跳转参数。


- `npm run test:contracts -- --platform web` 使用实际平台套件。`npm run test:contracts -- --all --strict` 串行运行五端。`npm run test:contracts:report -- --strict` 只汇总同一源码和契约版本的本地报告。缺少平台或报告过期时严格验收失败。PR 跳过商业 HarmonyOS 设备测试，仍执行 OpenHarmony 渲染测试。
- `npm run test:mutation` 在独立 Vitest 进程中变换源码，检查指定故障能否被行为断言发现。`-- --full` 增加变异。`npm run test:differential` 运行扩展随机种子。报告在 `.verification/tests/unit/mutation`。
- 安装 elan 后运行 `elan toolchain install leanprover/lean4:v4.33.1`，或把同版本 Lean 发行包解压到 `.verification/lean`。执行 `npm run test:ci -- formal` 验证无界协议模型及实现回放。CI 独立运行并纳入 Full test gate。
- [协议模型](../../formal/Protocol.lean) 假设输入已通过协议校验。自然数表示未溢出的标识符，ACK 抽象成功的 FinalizeRender 往返，重放允许返回已完成结果。证明覆盖模型的安全性质。实际 TS 的整数范围、传输时序和原生执行仍需运行时测试。

### 维护 Lean 验证

只运行静态证明用 `npm run test:formal`。单独运行 `npm run test:formal:replay` 会在 Node 内对照 24 个 Core 协议观察点和 12 个 JavaScript 语义观察点。两组样例只用于回归。这两个命令都无需原生设备。完整套件把定理名、应用证明和回放数据写入 `.verification/tests/formal/`。应用命令和属性示例见[业务校验](../diagnostics/agent-tools.md)。

1. [生成器](../../scripts/testing/generate-replay.mjs) 用 TypeScript Compiler API 读取生产方法。给每个被选中的判断指定输入投影，同时生成 [Replay.lean](../../formal/Replay.lean) 中的布尔函数、深嵌入表达式和逐条等价定理。[解释器](../../formal/Expression.lean) 使用短路求值，读取缺失对象的字段得到失败。Lean 要证明每组输入都返回与生成函数相同的成功结果。动作和循环使用专门的语句翻译及独立性质。
2. 修改支持的表达式后运行 `npm run formal:generate`，审阅生成差异，再运行 `npm run test:ci -- formal`。未覆盖的外围语法用 [contexts.json](../../formal/contexts.json) 检测变化。生成命令不会改这个文件。若检测到漂移，检查相应方法及状态映射、扩充翻译和变异测试，再用生成器导出的 `generate().contexts` 更新已复核的条目。指纹只检测变化，不提供等价性证明。
3. 新增定理放进对应 Lean 模块，并在[审计清单](../../scripts/agent/framework-proof.mjs)登记关键性质。CI 检查重新生成的一致性、编译警告和公理依赖，另用反转 ACK 条件、交换操作数、修改指令参数个数、错误后置条件、安全整数溢出和未支持调用验证失败路径。生成式定理与独立安全性质各自计数。
4. 业务应用执行 `npm run prove -- --framework` 时在独立目录重验安装包，不修改 SDK 或执行应用逻辑。

[框架扩展](../../scripts/agent/extensions.mjs) 通过 `defineRules` 提交固定摘要的领域库、定理清单及结构化模型。修改扩展时，检查 `extensions[].artifacts` 下的 `report.json`、`Extension.lean` 和 `lean.log`。CI 将框架的定理清单与 Lake 独立审计的清单逐项对照。还要用错误实现验证对应的证明会失败。

- `anseronui.framework` 验证 SDK 模型、源码回放和原生资源契约。`anseronui.application` 验证 TSX 转换与旧业务契约。`anseronui.ownership` 验证资源路径。`anseronui.interval` 为通用证明增加乘积区间引理。
- 扩展生成器和生成的 Lean 都属于受信任代码。只显式注册 SDK 内的扩展。AST 提取、输入投影和性质清单仍需审查。Lean 核验当前模块中的定理和公理依赖，无法判断清单是否遗漏了业务要求。

| 范围 | 已证明的性质 | 模型前提和未覆盖部分 |
| --- | --- | --- |
| [协议与回放](../../formal/Safety.lean) | 分块接收、冲突和结束条件，ACK 动作及最终提交门槛，重置屏障，任意长度事件序列的投影一致性和安全性 | 标识符和引用身份用自然数编码，观察成功的 FinalizeRender 往返。重置事件沿用协议状态转换。未推导 JSON 解析和传输行为 |
| Module | 单请求成功、失败、取消、重复和过时代际结果，删除先于回调，其他 owner 不受影响 | 请求 ID 在同一代不复用。未证明真实宿主取消或请求最终完成 |
| Hooks 与 Effect | 六类槽位顺序、数量、更新水位、依赖比较、清理和 setup 顺序、卸载及任意历史中的清理次数上界 | 单槽位抽象，Object.is 等价类和 setup 是否返回清理函数为输入。未证明用户回调内部逻辑及多组件重入 |
| [VirtualList](../../formal/Layout.lean) | 前缀和单调、单行更新、Fenwick 查询、二进制提升搜索、可见行覆盖和空窗口 | 非负且能精确表示的定点值，正确的 Fenwick 区间和与足够的搜索位数。未证明位运算溢出、底层数组建树更新或浮点舍入 |
| [JavaScript 堆与异常](../../formal/Memory.lean) | 分配、别名、原型查找、读写和删除、完整描述符重定义、NaN 和正负零比较、异常传播、finally 和定时器作用域恢复、清扫后查找保持 | 普通对象、无环原型、显式根及覆盖所有可达对象的标记。函数调用用参数建模。未覆盖 Proxy、特异对象、完整内建库和任意 JS 程序 |
| [资源生命周期](../../formal/Resources.lean) | [分析器](../../scripts/agent/memory.mjs) 提取句柄操作。逐路径验证身份、释放和逃逸，归纳证明任意有限次完成生命周期后无残留。正反例见 `.verification/tests/formal/resources.json` | 依赖声明的资源契约和清理执行条件。堆模型另证切断根和外部入边后，内部环不可达且在精确标记下可清扫。未从 TS 推导完整堆图 |
| [所有权](../../formal/Ownership.lean) | [业务示例](../../scripts/testing/fixtures/business/ownership.ts) 和[反例](../../scripts/testing/fixtures/business/ownership-leaks.ts) 覆盖 ref、集合、轮询、异步恢复、转移、根引用图和容量。CI 改写声明槽位与取消策略并要求 Lean 拒绝 | 词法资源片段证明投影语义保持。其他模型依赖结构提取。[原生契约](../../scripts/agent/native-ownership.mjs) 检查选定的源码片段和顺序，另验抽象模型。更新时核对各端实际操作及变异测试 |
| [Promise 与任务](../../formal/Jobs.lean) | 首次结算、链式转发、读取 then 抛错、重复回调、微任务优先、取消、任意有限交错下结算不可逆、原子锁互斥 | Job 原子执行。嵌套 thenable 逐次排入微任务。未覆盖回调内部重入、宿主公平性、真实时间和完整事件循环。共享内存限顺序一致的 32 位读写、加法和比较交换 |
| [脏节点与增量渲染](../../formal/Discovery.lean) | 最近 Provider、订阅表更新、任意有限依赖图的最小可达闭包、拓扑变化和增量与全量结果相等 | 渲染纯且深度有限。输入变更和依赖边已登记，队列通知所有后继并排空。未证明生产 TS 收集所有依赖、原生布局或像素结果 |
| [业务函数与状态机](../../scripts/agent/ts2lean.mjs) | ts2lean 验证计算、乘积区间、异步路径和任意有限事件序列的归纳性质。对[业务示例](../../scripts/testing/fixtures/business/orders.tsx)逐项生成证明，并验证错误版本会失败 | 信任 AST 提取、声明的输入域和不可变数据约定。循环和递归需要在展开预算内证明退出，异步输入按已结算的两种结果建模。未证明任意 TS、网络服务和宿主交互 |
| [源码翻译证书与资源检查](../../scripts/agent/source-proofs.mjs) | 在生成的应用中核对跨模块调用、导入 Lean 定理、修改依赖后的失败、对象滞留和峰值句柄数。结果见 `.verification/tests/formal/source-proofs.json` | 翻译证书从类型化表达式开始。按[当前构建的能力](../diagnostics/agent-tools.md#带扩展证书能力的-tslean-构建)选择用例。资源检查依赖建模的根和句柄操作 |
| [TSX 编译](../../formal/Compiler.lean) | 结构归纳证明所有有限描述符树的栈编译正确，模板字段模型保持动态表达式顺序、状态和异常。逐文件核对四种编译产物 | 信任 TS 解析、符号解析、归一化、模板解码和 JSX ABI。模板静态值已构造。未证明整个 lowerTSX 对所有合法 TSX 输入正确，也未证明 scriptc 后端 |
