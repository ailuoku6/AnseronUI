# 纯 TSX 组件和页面

这个示例仅依赖 `anseronui/ui`。使用支持 `kind: "ui"` 的 SDK，在当前目录运行 `npm pack`，然后在独立 App 内运行 `npm install /absolute/path/anseronui-example-ui-0.1.0.tgz` 和 `npm run setup`。此包尚未发布。

在已有页面中导入 `import { Counter } from '@anseronui/example-ui';` 后可以直接使用 `<Counter />`。

要复用整个页面，可以将新建 App 中已注册的 `src/pages/details.tsx` 改为以下内容。

```tsx
import { definePage } from 'anseronui/ui';
import { CounterScreen } from '@anseronui/example-ui';

export const detailsPage = definePage('details', CounterScreen);
```

执行 `npm run check`、`npm run typecheck`，再构建目标平台。打开详情页，点击「增加数量」，检查数字变为 1，再返回首页。

需要平台能力时可以参考[带原生模块的 npm 包](../native-plugin/README.md)。
