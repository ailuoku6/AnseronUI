# AnseronUI

**AnseronUI 是一个为 AI 编程而设计的跨端框架。** 用一份 TypeScript/TSX 共享页面布局、状态、交互和业务逻辑，覆盖 iOS、Android、Web、macOS 和 HarmonyOS。原生端将共享代码提前编译为机器码，Web 使用 JavaScript。各平台负责渲染控件和提供系统能力。

[快速开始](docs/getting-started/quick-start.md) · [组件 API](docs/reference/components.md) · [AI 编程与 Lean 校验](docs/diagnostics/agent-tools.md)

## 用 Lean 校验 AI 生成的代码

新建应用自带 `AGENTS.md`、TSX 开发和调试指南。AI 可以用 `npx anseronui describe Button --json` 查询当前 SDK 的按钮属性，用 `npm run check -- --json` 定位类型和 TSX 错误。对于类型难以表达的业务规则，可以把要求写在函数旁边，交给 Lean 校验。

例如，新应用的[首页计数器](scripts/templates/app/src/pages/home.tsx)要求每次恰好加一。

```ts
/**
 * @requires value >= 0 && value <= 1000000
 * @prove result => result > value && result === value + 1
 */
function increment(value: number): number {
  return value + 1;
}
```

[安装 Lean](docs/diagnostics/agent-tools.md#用-lean-验证页面和业务函数) 后，在应用目录运行 `npm run prove -- --page home`。框架用 [ts2lean](https://www.npmjs.com/package/ts2lean) 从 TypeScript 语法树生成 Lean 代码，证明对 0 到 1,000,000 范围内的每个整数输入，返回值都满足 `@prove`。如果 AI 把实现改成 `value + 2`，类型检查仍会通过，Lean 校验会失败。

新建应用的 [业务需求清单](scripts/templates/app/business.contracts.json) 把每条规则关联到具体函数。AI 可用 `npm run contracts:write` 生成缺失的注释，再运行 [`npm run prove:ci`](docs/diagnostics/agent-tools.md#业务契约与持续集成) 检查已证明的函数占比。默认要求纳入检查的业务函数全部通过。对只用 `bigint` 和 `boolean` 的同步计算，还可以要求 [跨模块翻译证书](docs/diagnostics/agent-tools.md#验证跨模块翻译证书)。

本地开发可选用 Lean 校验，无需真机或模拟器。它还可以检查 [TSX 转换](docs/diagnostics/agent-tools.md#如何判断结果)、[状态更新](docs/diagnostics/agent-tools.md#页面状态)和[资源释放](docs/diagnostics/agent-tools.md#检查资源是否释放)。证明只覆盖支持的模型和声明的条件。用 `npm run verify` 检查点击、跳转和返回等交互，再到目标平台验证实际表现。

## 环境

开发 App 只需准备目标平台的环境。当前主要验证主机为 **Apple Silicon Mac**；iOS 和 macOS App 必须在 Mac 上构建。下表列出的是应用开发要求，框架源码开发另见[参与开发](CONTRIBUTING.md)。

### 通用

- **Node.js 24+、npm**。用 `node --version` 和 `npm --version` 检查。
- 安装 npm 依赖时保留 **optional dependencies**，编译器的主机工具和 runtime 包通过它们分发。
- 首次安装与 `npm run setup` 需要访问 npm registry。`setup` 使用 npm 包内的固定版本编译器源码准备工具链。

### 各平台

| 目标 | 开发主机与必需工具 | 运行设备与最低版本 |
| --- | --- | --- |
| **iOS** | Mac、与主机 macOS 兼容的**完整 Xcode**、Xcode 中安装的 iOS Simulator runtime、**Python 3**、**Zig** | 当前模拟器和真机产物均为 **arm64**；模拟器使用 Apple Silicon Mac；最低 **iOS 15** |
| **Android** | **JDK 17–22**（推荐 17，支持 Android Studio 自带的 **JBR 21**）、**Android SDK Platform 35**、SDK Build-Tools、Platform-Tools（`adb`）、**NDK (Side by side)**、**Zig** | **arm64-v8a** 真机或 ARM64 模拟器，最低 **Android 8.0 / API 26**；当前不支持 x86/x86_64 模拟器 |
| **macOS** | **Apple Silicon Mac**、**macOS 15+ 构建主机**、**完整 Xcode**（提供 macOS SDK、Clang 和 Swift） | 当前产物为 **arm64**；部署目标声明为 **macOS 14**，验证边界见 [AppKit Renderer](packages/render-macos/README.md) |
| **HarmonyOS** | **DevEco Studio 6.0.1 / HarmonyOS 6.0.1 API 21 SDK**、SDK 内的 Native Clang/LLVM、另装的**主机 LLVM 23**、Python、`patch` | 当前产物为 **arm64**；设备或模拟器需 **HarmonyOS 6.0.1 / API 21+**；真机需配置 DevEco 开发者签名 |
| **Web** | Vite 随 npm 依赖安装 | 支持 **ES modules** 的现代浏览器 |

Zig 需自行安装并加入 `PATH`，用 `zig version` 检查。AnseronUI 的 iOS、Android 和可选 Wasm AOT 构建使用它；Web 使用 JavaScript。Xcode 和 NDK 仍需分别安装。Gradle 使用工程内的 Wrapper，无需全局安装；`pnpm` 由 npm 依赖提供，无需全局安装。

### iOS 配置

仅安装 Xcode Command Line Tools 不够。安装完整 Xcode 后，打开一次完成 SDK、许可和附加组件安装，再在 Xcode 设置中安装 iOS Simulator runtime。命令行应选择完整 Xcode：

```sh
sudo xcode-select --switch /Applications/Xcode.app/Contents/Developer
xcodebuild -version
xcrun simctl list devices available
python3 --version
zig version
```

Xcode 安装在其他目录时，调整 `xcode-select` 的路径。`npm run ios` 面向模拟器；模拟器构建不要求开发团队。真机安装和分发需在 Xcode 配置签名，见[构建与运行](docs/reference/build.md)。

### Android 配置

推荐通过 Android Studio 的 SDK Manager 安装 SDK Platform 35、Build-Tools、Platform-Tools 和 NDK (Side by side)。使用模拟器时，还需安装 Android Emulator 并创建 **ARM64 AVD**；真机需开启 USB 调试并授权电脑。

在 shell 中配置 SDK 路径。以下是 macOS 的默认安装位置：

```sh
export ANDROID_HOME="$HOME/Library/Android/sdk"
export PATH="$ANDROID_HOME/platform-tools:$ANDROID_HOME/emulator:$PATH"
adb devices
zig version
```

- SDK 路径可用 `ANDROID_HOME` 或 `ANDROID_SDK_ROOT` 指定。Linux 默认目录为 `~/Android/Sdk`；自定义安装使用实际路径。
- 构建脚本默认选择 SDK `ndk/` 目录中版本最高的 NDK；需要固定版本时设置 `ANDROID_NDK_ROOT`。
- `JAVA_HOME` 应指向 JDK 安装目录。App 构建脚本接受 **17–22**，Java/Kotlin 编译目标保持 **17**。已有 JDK 21 无需再安装 17；JDK 25 不适用于当前 Gradle 8.9。
- 在 macOS 上，构建脚本依次尝试兼容的 `JAVA_HOME`、已安装的 JDK 17 和 Android Studio 自带的 JBR。其他主机需显式配置 `JAVA_HOME`。

HarmonyOS 的 SDK 路径、`HARMONY_LLVM_CLANG`、设备连接和签名配置见 [HarmonyOS 指南](docs/platforms/harmonyos.md)。各平台的设备选择、Release 构建和签名命令见[构建与运行](docs/reference/build.md)。

## 开始

准备好上述通用环境和一个目标平台后，创建应用：

```sh
npx anseronui create hello-app --application-id com.example.hello
cd hello-app
npm install
npm run setup
npm run ios
```

`npm run android`、`npm run macos`、`npm run harmony` 运行其他原生平台。Web 使用 `npm run build:web` 和 `npm run dev:web`。

完整的第一次运行见[快速开始](docs/getting-started/quick-start.md)。接着改页面：[编写页面](docs/getting-started/pages.md)。

## 文档

应用文档按页面、界面、能力、工程四部分组织，见[文档目录](docs/README.md)。修改框架见[参与开发](CONTRIBUTING.md)。

## 许可

AnseronUI 自有代码采用 [MIT](LICENSE)。分发时保留适用的版权和许可声明。第三方组件的许可要求见[第三方声明](THIRD_PARTY_NOTICES.md)。
