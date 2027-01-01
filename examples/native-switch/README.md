# 用 npm 分发和封装原生开关

这个示例包提供一个 TSX 组件和五个平台工厂。Android 使用 Switch，iOS 使用 UISwitch，macOS 使用 NSSwitch，HarmonyOS 使用 ArkUI Toggle，Web 使用 checkbox。所有实现共用注册名 `Example.Switch`。这是示例包，未发布到 npm。

## 在独立 App 使用

使用包含插件注册表合并修复的 AnseronUI SDK。在示例目录运行 `npm pack`，然后在 App 根目录执行以下命令。

```sh
npm install /absolute/path/anseronui-example-switch-0.1.0.tgz
npm run setup
```

在已有 TSX 页面中使用组件，无需在原生入口手动注册。自定义宿主要保留生成的插件注册调用。

```tsx
import { useState } from 'anseronui/ui';
import { NativeSwitch } from '@anseronui/example-switch';

export function Notifications() {
  const [enabled, setEnabled] = useState(false);
  return <NativeSwitch
    value={enabled}
    accessibilityLabel="通知"
    onValueChange={(next: boolean) => setEnabled(next)}
  />;
}
```

`value` 用来同步状态。用户切换时，原生工厂发出一次 `change`，组件将布尔值交给 `onValueChange`。回调应把值写回状态。属性更新不会触发用户事件。AOT 编译时请显式标注自定义回调参数类型。

如需读取控件状态，可以从包导入类型 `SwitchHandle`，创建 `useRef<SwitchHandle | null>(null)`，把它传给组件的 `ref`，并在事件中调用 `await control.current?.getValue()`。卸载后 ref 清空。安装、升级或移除原生包后需要重新构建应用。

## 制作自己的控件

1. 在 `src/switch.tsx` 调用 `createNativeComponent`，将公共属性转为可序列化的 `nativeProps`，将原生事件转为类型明确的回调。用 `useImperativeHandle` 只公开需要的方法。
2. 在各端工厂使用相同的唯一名称。每个挂载节点创建独立控件，处理完整属性、方法、事件和销毁。不要占用框架内置组件名。
3. 在 `package.json` 声明共享源码入口和每个目标平台的实现。发布时把包名、工厂名和注册名换成自己的名称，将框架 peer 依赖下限设为经过验证的正式版本。
4. 运行 `npm pack --dry-run` 检查文件清单。使用真实归档在独立 App 中测试，避免依赖框架源码仓库的相对路径。

## 回归验证

框架仓库的 `npm run test:ci -- consumer` 会在临时独立 App 中打包安装此示例并用 WebKit 验证。也可使用专用测试 App，将 `test/home.tsx.fixture` 作为该 App 的 `src/pages/home.tsx`，保留默认的 home 路由。不要替换业务工程的首页。

在测试 App 中执行 `npm run check`、`npm run typecheck` 和 `npm run build:web`，在仓库根目录运行 `node examples/native-switch/test/web.mjs /absolute/path/to/test-app`。在 Apple Silicon Mac 上还可先在测试 App 中执行 `npm run build:macos`，再从仓库根目录执行 `bash examples/native-switch/test/macos.sh /absolute/path/to/test-app`。该测试连接独立 App 已编译的 Core、生成的注册表和插件 Swift 源码。
