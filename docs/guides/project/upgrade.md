# 升级 AnseronUI

适用于 `anseronui create` 创建的 npm 应用。先提交应用的原生改动。在应用根目录执行以下命令。可以把 `latest` 换成指定版本。

```sh
npm install --save-exact anseronui@latest
npm run setup
npm run check
npm run typecheck
```

重新构建使用的平台，例如 `npm run build:android`。提交 `package.json` 和 `package-lock.json`。不要复用 `--no-build` 的旧产物。

## 检查宿主入口

如果应用的入口仍包含整套渲染器初始化和生命周期逻辑，安装目标版本后执行一次宿主检查。

```sh
npx anseronui upgrade --dry-run
npx anseronui upgrade
git diff
```

命令使用应用已安装的 SDK。它只检查 8 个入口和构建脚本，不安装依赖。加 `--json` 可读取逐文件结果。预览不会写入文件。

| 结果 | 处理 |
| --- | --- |
| `current` | 已与当前模板一致，保持原样。 |
| `update` | 内容与已知的 0.3.1 默认模板完全一致。执行时备份原件并替换。 |
| `review` | 保留本地内容。缺失文件也保持缺失。对照建议文件，按需手工合并。 |

命令输出本次的 `.anseronui/upgrade-*/` 目录。`original/` 保存被替换的文件，`suggested/` 提供待审查的模板。两者都按应用相对路径排列。需要撤销时，将 `original/` 中的文件复制回对应位置。遇到符号链接时命令会停止。

例如，定制过 `MainActivity.kt` 的应用可以保留自己的 Activity，也可以继承 `AnseronUIActivity`，把自定义插件接入 `makeExtensions()`。覆盖生命周期方法时保留对 `super` 的调用。自定义 iOS 生成器需要编入 SDK 的 `scripts/hosts/ios/*.swift` 才能使用新的委托基类。检查差异后再次运行 `npm run setup`，构建并测试各端。

## 原生代码放在哪里

| 平台 | 应用维护 | SDK 提供 |
| --- | --- | --- |
| iOS | `platforms/ios/*.swift`、`Info.plist` | App 和 Scene 委托、根控制器、Xcode 工程生成器 |
| Android | `MainActivity.kt`、Manifest、依赖和签名 | Activity 基类、插件和渲染器 Gradle 脚本 |
| macOS | `platforms/macos/*.swift` | AppKit 委托、窗口、菜单和页面生命周期 |
| HarmonyOS | `platforms/harmony/` 下的 Ability、服务、签名和自定义页面 | 构建副本中的 ArkTS 渲染器、默认页面和原生绑定 |
| Web | `web/main.ts`、样式和 Vite 配置 | `mountBrowserApp` 管理页面栈和浏览器事件 |

`.anseronui/` 是本地缓存。框架、编译器和原生运行时随同一个 npm 版本更新。刷新 SDK 时，若原生源码有改动或缺少校验记录，CLI 会将源码备份到 `.anseronui/native-backup-*/`，并显示路径。请检查差异并把需要的改动移入应用。备份不会参与构建。

默认生成器使用 `.anseronui/ios/App.xcodeproj`，不会导入已有工程中手改的 target 或签名设置。若依赖这些设置，先将其放入应用自己的生成器。鸿蒙在 `.anseronui/harmony/` 构建，`entry/src/main/ets/anseronui/` 来自 SDK。请把该目录及 SDK 缓存里的定制移到应用代码或插件中。

`--local-framework` 应用跟随源码仓库。通过 `integrate` 接入的原生项目由宿主维护构建配置。这两种工程不使用 `upgrade` 命令。
