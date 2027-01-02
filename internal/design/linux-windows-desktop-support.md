# Linux 与 Windows 桌面应用支持方案

## 目标

为共享 TSX 应用增加 Linux 和 Windows 原生桌面构建。两端继续使用现有 Core、业务包和版本化宿主协议。平台宿主负责窗口、控件、文本测量、输入、系统服务和打包。

首个里程碑交付可启动的 x64 Debug 应用，并覆盖常用组件、布局、文本、点击、输入、滚动、路由和生命周期。Release、签名、更多架构和完整系统服务随后扩展。

## 当前边界

- `packages/render-macos` 是 Swift/AppKit Renderer。`scripts/macos-app.mjs` 直接用 Apple 工具链生成 `.app`。
- `scripts/build-core.mjs` 已支持 Linux x64 和 Windows x64 Core 静态归档，并已加入交叉链接 smoke suite。
- GTK 4 C 宿主、WinUI 3 C# 宿主、CLI target、应用模板和专用 CI suites 已实现初版。
- `packages/core/native` 提供 C transport 接口。协议本身不依赖 Apple UI API。
- scriptc vendor 中有 Linux 与 Windows runtime 包。它们让 Core 交叉编译具备基础，但不提供桌面窗口、宿主 ABI 或 Renderer。
- 现有 Android 和 macOS Renderer 证明平台控件实现是独立工作项。共享协议不代表可以复用已有平台视图代码。

## 建议架构

新增两个平台 Renderer 和宿主包。

- Linux：`packages/render-linux`，C、GTK 4、GLib 主循环。以 GTK 控件呈现基础节点，Pango 提供文本测量。
- Windows：`packages/render-windows`，C#、WinUI 3、Windows App SDK。以 WinUI 控件呈现基础节点，并通过 XAML 文本测量。
- Core：已加入 `linux-x64`、`windows-x64` 构建目标。Linux 使用 glibc 2.34 基线，Windows 使用 x64 GNU ABI。Linux arm64、musl 和 Windows arm64 尚未实现。
- Transport：在各 Renderer 包内提供薄 C/C++ 适配层，调用 `packages/core/native` 的稳定 C 接口。Core 继续在专属 worker 线程执行，控件更新和测量回到 GUI 主线程。
- 项目模板：生成 `platforms/linux`、`platforms/windows` 宿主入口和依赖配置。生成器只创建宿主项目，不复制整套 Renderer 源码。
- CLI：加入 `anseronui build linux`、`anseronui build windows`。桌面宿主原生构建必须在目标操作系统执行。CI 可独立验证可交叉编译的 Core，但不把它当成完整应用构建。

选择各自平台的 UI toolkit，可以保留桌面控件的原生输入、无障碍、字体和窗口行为。GTK 4 与 WinUI 3 的开发工具链不同，因此两个 Renderer 的测试和发布工作流也分开维护。

## 构建产物

| 平台 | Debug 首版 | Release 后续 |
| --- | --- | --- |
| Linux x64 | 可运行目录，含可执行文件和 GTK 运行依赖说明 | `.tar.gz`，随后可增加 AppImage 或发行版包 |
| Windows x64 | 可运行目录，含 exe 和 Windows App SDK 运行依赖 | `.zip`，随后可增加 MSIX 和签名 |

Linux 首版不承诺系统包集成或自包含运行时。Windows 首版明确 Windows App SDK 的部署方式，优先使用 unpackaged deployment 降低首轮安装链路复杂度。选定安装包形式前，应验证应用身份、升级和卸载行为。

## 实施阶段

### 1. 核心目标与宿主探针

- Core target、manifest target identity、工具链配置和静态库合并已接入。
- 交叉编译 suite 已链接最小 C 宿主，并验证两种目标归档。
- 仍需在原生 Linux x64 runner 和 Windows x64 runner 上运行该探针，验证启动与退出释放。
- 原生 runner 需继续验证 scriptc runtime 与 `packages/core/native` 的启动及线程行为。

### 2. 最小原生 Renderer

- 创建窗口、根视图和文本、容器、按钮、输入框、滚动视图。
- 实现 Commit 校验、节点拓扑、属性更新、事件回传、测量往返、ACK、surface reset 和 destroy。
- 验证布局尺寸、键盘焦点、DPI 缩放、窗口 resize、深浅色和字体回退。
- 为两端分别加入 renderer 单元与宿主集成回归测试。

### 3. 应用命令与模板

- 扩展 CLI target 校验和 build orchestration。
- 增加 `platforms/linux`、`platforms/windows` 模板与依赖检查。
- 加入图标、应用名、application ID、资源拷贝和构建指纹。
- 为 CLI 生成的示例项目运行完整构建与启动冒烟。

### 4. Release 与分发

- 固定最低系统版本和架构矩阵。
- Linux 确定动态依赖策略、发行版兼容基线和安装包格式。
- Windows 验证 MSIX 或安装器、签名、升级和卸载。
- 为发布产物生成校验和，并保留未签名本地构建路径。

## 测试与 CI

- `desktop-core` 在 Ubuntu runner 交叉链接两种目标归档。`desktop-linux-app` 在 Ubuntu 安装 GTK 4、JSON-GLib 和 Xvfb 后编译宿主，启动页面、发送 tap 并检查更新后的提交。
- `desktop-windows-app` 在 Windows 2022 runner 构建 WinUI 宿主和 Core DLL，启动页面、发送 tap 并检查更新后的提交。
- 两端都运行共享 `npm test`、Core target probe、renderer regressions、模板消费者构建和 Debug 应用启动。
- 视觉回归检查控件几何、文本非空像素、输入事件和窗口 resize。截图测试按系统字体与 DPI 设定容差，不依赖固定机器字体栅格。
- CI suites 注册到 `scripts/testing/suites.mjs`，工作流 runner、前置依赖和覆盖范围同步写入 `docs/contributing/testing.md`。
- 交叉编译只验证 Core 归档。目标系统上的宿主构建、启动和交互测试各自必须有原生 runner。

## 风险和决策点

- **Core runtime 可移植性**：scriptc 有相关 runtime 包，但应用构建尚未接入。需确认线程、文件、动态库和异常符号的真实链接行为。
- **文本和布局差异**：Pango、DirectWrite 与 Apple、Android 字体度量不同。共享 Flex 语义可复用，测量像素和控件内边距不能假设完全相同。
- **GTK 运行依赖**：Linux 系统的 GTK、GLib、Pango 版本与打包方式会影响可运行范围。首版用 Ubuntu LTS 设定验证基线。
- **Windows App SDK 部署**：WinUI 3 对运行时和 Windows 版本有要求。首版应记录最低 Windows 版本、部署模式和所需 redistributable。
- **系统服务覆盖**：通知、文件选择、剪贴板、启动参数和托盘行为需要逐项定义 Linux 与 Windows 映射，不能从 macOS 服务直接推断。
- **无障碍**：节点 role、label、focus 和 action 应映射到 AT-SPI 与 UI Automation，并为读屏器安排手动验证。
- **跨平台依赖成本**：Linux 与 Windows 各自需要持续集成 runner、工具链缓存和发行包维护。不要将 Windows SDK 或 GTK SDK 下载进仓库。

## 验收条件

1. 已在 CI suite 注册 Linux x64 和 Windows x64 应用构建、页面启动及 tap 驱动状态更新检查。
2. 两个宿主实现基础 View、Text、TextInput、frame、tap、input 和文本测量，并在关闭窗口时释放 Core。
3. Shared unit 与 Core 交叉链接 suite 已可在本机运行，GTK 和 WinUI 应用 suites 分别在目标 runner 执行。
4. GTK/WinUI 应用目前是基础宿主。完整 PatchProps、提交分块、ResetSurface、图片/视频、系统服务、无障碍、DPI 和打包分发尚未覆盖。
5. Release、签名和发行包尚未宣布支持。

## 尚需通过原型确认

- Linux 采用 GTK 4 的具体最低版本与 system package baseline。
- Windows 采用 unpackaged WinUI 3 的最低 Windows 版本及 Windows App SDK 版本。
- Linux 是否先仅支持 x64，以及 Windows arm64 是否与 x64 同一版本加入。
- 首个 Release 版本是否提供 AppImage、MSIX 或安装器。
