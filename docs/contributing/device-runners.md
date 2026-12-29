# 设备测试 runner 接入

Android 设备测试由 GitHub 托管 Ubuntu runner 自动创建 API 35 x86_64 模拟器，使用 KVM 加速，每次 push 和 PR 执行，无需注册 runner 或设置 `ANSERONUI_ANDROID_CI`。OpenHarmony 渲染测试也在托管 Ubuntu 上必跑，由 QEMU 启动 Oniro ARM64 模拟器。本页的自托管接入步骤仅用于可选的商业 HarmonyOS 设备测试。测试入口与报告见[自动测试](testing.md)。

## 准备公共工具

使用 Linux x64 主机，安装 Node.js 24+、Python 3、Zig 0.15.2、LLVM 和兼容 DevEco 工具的 JDK。确保 runner 用户能访问 npm 和 pnpm registry。运行以下命令检查环境。

```sh
uname -sm
node --version
python3 --version
zig version
java -version
```

## 在 Apple Silicon Mac 上本地测试 Android（可选）

安装 JDK 17、Android Studio 和 SDK Command-line Tools。Android Studio 的 SDK Manager 中安装 Platform 35、Build Tools 35.0.0、NDK 27.2.12479018、Platform Tools 与 Emulator。默认 SDK 位置示例：

```sh
export ANDROID_HOME="$HOME/Library/Android/sdk"
export ANDROID_NDK_ROOT="$ANDROID_HOME/ndk/27.2.12479018"
export JAVA_HOME="$(/usr/libexec/java_home -v 17)"
export PATH="$JAVA_HOME/bin:$ANDROID_HOME/platform-tools:$ANDROID_HOME/emulator:$ANDROID_HOME/cmdline-tools/latest/bin:$PATH"
java -version
sdkmanager 'platforms;android-35' 'build-tools;35.0.0' 'ndk;27.2.12479018' 'platform-tools' 'emulator' 'system-images;android-35;google_apis;arm64-v8a'
```

在 SDK Manager 接受所需许可。在 Device Manager 创建 API 35、`arm64-v8a` 模拟器并启动。也可以连接 API 26+ 的 arm64 设备并接受 USB 调试授权。检查目标：

```sh
adb devices
export ANDROID_SERIAL='替换为上一步的设备序列号'
adb -s "$ANDROID_SERIAL" shell getprop ro.product.cpu.abilist
adb -s "$ANDROID_SERIAL" shell getprop sys.boot_completed
```

ABI 必须包含 `arm64-v8a` 或 `x86_64`；启动状态应为 `1`。Intel/AMD 主机使用 x86_64 系统镜像，Apple Silicon 使用 arm64-v8a。测试会自动选择 ABI，或通过 `ANSERONUI_ANDROID_ABI` 指定。x86_64 构建需要 LLVM 22+，默认 Linux 命令为 `clang-22`，macOS 为 Homebrew LLVM；自定义路径设置 `ANSERONUI_ANDROID_LLVM_CLANG`。测试脚本会设置和移除端口 5174 的 `adb reverse`。

## HarmonyOS

Linux 设备任务需要 DevEco 命令行工具、HarmonyOS 6.0.1（API 21）SDK、可执行的 hdc 和已连接的 ARM64 测试设备。下面以工具根目录 `/opt/deveco` 为例，按实际安装设置路径与 JAVA_HOME。启用前必须在该主机上验证整个套件。

```sh
export DEVECO_STUDIO_HOME=/opt/deveco
export JAVA_HOME=/opt/deveco/jbr
test -x "$DEVECO_STUDIO_HOME/tools/hvigor/bin/hvigorw"
test -x "$DEVECO_STUDIO_HOME/tools/node/bin/node"
export DEVECO_SDK_HOME="$DEVECO_STUDIO_HOME/sdk"
export HARMONY_NATIVE_SDK="$DEVECO_SDK_HOME/default/openharmony/native"
export HARMONY_LLVM_CLANG="/usr/bin/clang-22"
export HARMONY_HDC="$DEVECO_SDK_HOME/default/openharmony/toolchains/hdc"
"$HARMONY_LLVM_CLANG" --version
"$HARMONY_HDC" list targets
export HARMONY_DEVICE='替换为上一步的目标 ID'
"$HARMONY_HDC" -t "$HARMONY_DEVICE" shell param get const.ohos.apiversion
```

API 必须为 `21`。默认模拟器使用 SDK 的调试签名。真实设备需要匹配应用标识与设备的签名、描述文件和系统授权，按 [HarmonyOS 构建说明](../platforms/harmonyos.md) 配置。不要将真实设备签名材料提交到仓库。

HarmonyOS 构建使用 DevEco 自带 Java。若与 Android 共用一台主机，确认 runner 的 `JAVA_HOME` 不会为 DevEco 选中不兼容版本。

## 注册与启动 runner

1. 打开仓库 Settings → Actions → Runners → New self-hosted runner，选择 Linux / x64。
2. 在源码 checkout 以外的目录执行 GitHub 页面给出的下载、解压与 `config.sh` 命令。页面生成的注册 token 仅用于注册，不写入仓库。
3. 注册时添加 `anseronui-harmony` 标签。保留默认的 `self-hosted`、`Linux`、`X64` 标签。
4. 在启动 runner 的终端中设置上述平台环境变量。运行 `./run.sh`。保持终端开启和设备在线，确认页面显示 **Idle**。

需要后台常驻时，使用 runner 自带的 `svc.sh` 为当前登录用户安装服务。安装前在同一终端执行 `./env.sh`，保存 PATH。平台变量写入 runner 目录的 `.env`，使用真实绝对路径，不写 `$HOME` 等 shell 表达式。修改 `.env` 后重启服务。保持设备可访问。

同一主机只启动一个 HarmonyOS runner 进程，避免争用设备。

## 验证并启用

在 runner 用户的仓库 checkout 中执行：

```sh
npm ci --ignore-scripts
npm run test:ci -- harmony
```

先确认 suite 成功，再在仓库 Settings → Secrets and variables → Actions → Variables 中添加：

| 变量 | 值 | 启用条件 |
| --- | --- | --- |
| `ANSERONUI_HARMONY_LINUX_CI` | `true` | HarmonyOS runner 在线且本地 suite 通过 |

在 Actions → Tests → Run workflow 手动运行一次。检查 Android 和 HarmonyOS 设备 job、上传的 artifacts 与 `Full test gate`。随后每次 push 自动执行同一工作流。将 `Full test gate` 加入分支保护的 required checks。

HarmonyOS 变量未启用时，该设备 job 可跳过，不阻止测试 gate 或发布，summary 保留跳过状态。已启用的设备测试失败或取消会阻止 gate 和发布。变量启用但 runner 离线时，GitHub 会等待匹配 runner；将其恢复在线或关闭对应变量。跳过不代表已完成 HarmonyOS 设备验证。

## 排查接入失败

| 现象 | 检查 |
| --- | --- |
| job 一直 queued | runner 在线状态、四个标签、仓库/runner group 的访问权限 |
| JDK 错误 | runner 进程内的 `JAVA_HOME` 与 `java -version`；Android 必须可找到 JDK 17 |
| 找不到设备 | `ANDROID_SERIAL` / `HARMONY_DEVICE`、USB 授权、模拟器是否启动 |
| 找不到工具 | runner 保存的 PATH 与 `.env`；修改后重启 runner |
| 端口 5174 被占用 | 结束上一轮测试或其他 fixture 服务，再执行套件 |
| Harmony 报告 blocked | 查看 acceptance 报告中的系统授权/配额项，处理后重跑；blocked 不能作为通过 |
| 媒体一直 waiting | 检查设备媒体解码、首帧与渲染日志；不得跳过首帧断言 |
