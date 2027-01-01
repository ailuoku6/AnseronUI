# 在一个 npm 包里提供原生模块、组件和页面

`@anseronui/example-device` 提供读取系统信息的 `useDevice()`、可嵌入的 `DeviceCard` 和带返回按钮的 `DeviceScreen`。包内有 Android、iOS、macOS 和 Web 适配器，未实现 HarmonyOS。此示例未发布到 npm。

## 在独立 App 里使用

在示例目录运行 `npm pack`，然后在通过 `anseronui create` 创建的应用根目录安装生成的归档。

```sh
npm install /absolute/path/anseronui-example-device-0.1.0.tgz
npm run setup
```

要在首页里嵌入设备卡片，在 `src/pages/home.tsx` 导入组件，在已有的 `View` 内加入 `<DeviceCard />`。

```tsx
import { DeviceCard } from '@anseronui/example-device';
```

要复用整个页面，将示例 App 的 `src/pages/details.tsx` 改为以下内容，保留原有的 `details` 路由和首页跳转按钮。

```tsx
import { definePage } from 'anseronui/ui';
import { DeviceScreen } from '@anseronui/example-device';

export const detailsPage = definePage('details', DeviceScreen);
```

新增路由时，在 App 的 `anseronui.config.json` 的 `pages` 数组注册本地页面文件和导出名。应用决定路由名和入口，安装插件不会修改路由表。

运行 `npm run check` 和 `npm run typecheck`，再重新构建目标平台。分别在首页和详情页点击「读取设备」，确认显示平台和版本。返回首页后检查已读取的信息是否保留。

## 只使用原生能力

```tsx
import { useDevice } from '@anseronui/example-device';
import { Button } from 'anseronui/ui';

function DeviceButton() {
  const device = useDevice();
  return <Button title="读取设备" onClick={async () => {
    const info = await device.info();
    console.log(info.platform, info.version);
  }} />;
}
```

## 制作自己的包

- 在 `package.json` 中用 `peerDependencies` 声明兼容的 AnseronUI 版本。让 `exports["."]` 和 `anseronui.typescript` 指向同一个 `.ts` 入口。
- 把共享的 TS 和 TSX 源文件放在入口所在目录或其子目录中，随 npm 包分发。组件使用 `anseronui/ui`，通过根入口导出。原生端会将这些源码和 App 一起编译。
- 通过 `anseronui` 清单声明各端工厂和源文件，构建时由 CLI 自动生成注册表。所有目标端都需要对应适配器。示例使用 schema 2，支持 macOS。需要 HarmonyOS 时使用 schema 3 并提供 C++ 实现。
- 替换包名、原生工厂名和模块名 `example.device`，确保调用端与各端注册名一致。发布前检查 `npm pack --dry-run` 输出，并在目标平台测试安装后的归档。
