# 组件与界面 API 参考

本页列出共享 TSX 可用的 UI 组件和常用属性。布局、样式和交互专题见本页末尾的链接。本文不描述原生服务或平台 Renderer API。

## 组件

从 `anseronui/ui` 导入组件和 Hooks。跨平台页面使用这些组件，不直接创建 DOM、UIView、Android View 或 NSView。

| 组件 | 用途 | 主要属性和事件 |
| --- | --- | --- |
| `View` | 布局容器 | `style`、触摸事件、`onLayout` |
| `Text` | 普通文本 | `numberOfLines`、`ellipsizeMode`、文本样式 |
| `RichText` | 多种样式的文本段 | `spans`、`numberOfLines`、`onSpanClick` |
| `Button` | 可访问的按钮 | `title`、`disabled`、`onClick`、`onLongPress` |
| `TextInput` | 文本输入 | `value`、`onChangeText`、键盘类型、焦点和提交事件 |
| `ScrollView` | 垂直滚动 | `scrollEnabled`、滚动指示器、`onScroll`、`scrollTo` |
| `Image` | 图片 | `src`、`dmSrc`、`placeholderSrc`、`resizeMode`、加载事件 |
| `Video` | 视频 | `src`、`playControl`、`autoplay`、`loop`、`muted`、播放事件 |
| `NativeComponent` | 自定义原生视图 | `name`、`nativeProps`、原生事件和 ref |
| [`Canvas`](#canvas-与帧调度) | 二维绘制 | `onDraw`、`ref`、`style` |
| `DateTimePicker` | 系统日期与时间选择 | `value`、`onChange`、`disabled` |

这些组件支持 `style`、`ref`、`testID`、无障碍属性、`key` 和通用触摸事件。描述、角色、读屏动作、播报和聚焦见[无障碍](../guides/ui/accessibility.md)。具体类型以 [`packages/ui/src/index.ts`](../../packages/ui/src/index.ts) 为准。

## 常用属性

```tsx
<Text numberOfLines={2} ellipsizeMode="tail">说明文字</Text>

<TextInput
  value={name}
  placeholder="姓名"
  onChangeText={setName}
  onSubmitEditing={submit}
/>

<Image
  src="asset://avatar.png"
  resizeMode="cover"
  style={{ width: 64, height: 64 }}
/>

<Video
  src="asset://intro.mp4"
  playControl={playing ? "play" : "pause"}
  onPlaybackStateChange={setPlaybackState}
/>

<View style={{ glassEffect: true, glassEffectStyle: "regular", glassEffectInteractive: true }}>
  <Text>Glass surface</Text>
</View>
```

`TextInput` 是受控组件，使用 `value` 保存当前文本。图片和视频应设置可计算的宽高。媒体文件的打包位置和平台限制见[资源与媒体](#资源与媒体)。

## Canvas 与帧调度

`Canvas` 在 Web、iOS、macOS、Android 和 HarmonyOS 上绘制二维图形。给画布设置尺寸或布局约束。坐标使用布局单位，原点在左上角，向右和向下为正。无需手动乘屏幕密度。

静态图形用 `onDraw`。回调在组件求值时同步记录命令。每次绘制从透明画布开始，宿主保留最近一整幅图供重绘使用。

```tsx
import { Canvas } from 'anseronui/ui';
import type { CanvasContext2D } from 'anseronui/ui';

function Board() {
  return <Canvas style={{ width: 200, height: 60 }}
    onDraw={(ctx: CanvasContext2D) => {
      ctx.fillStyle = '#15304b';
      ctx.fillRect(0, 0, 200, 60);
      ctx.beginPath();
      ctx.arc(100, 30, 18, 0, Math.PI * 2);
      ctx.fillStyle = '#50e3b0';
      ctx.fill();
    }} />;
}
```

动画用 `useAnimationFrame(callback, enabled = true)`。通过 ref 调用 `drawCanvas` 可替换整幅图，跳过 TSX 更新和布局。返回的 Promise 在宿主接收命令后完成，实际显示时间由平台决定。

```tsx
import { Canvas, drawCanvas, useAnimationFrame, useRef } from 'anseronui/ui';
import type { NodeHandle } from 'anseronui/ui';

function MovingDot(props: { running: boolean }) {
  const canvas = useRef<NodeHandle | null>(null);
  const x = useRef(0);
  useAnimationFrame(async (_time, delta) => {
    const node = canvas.current;
    if (!node) return;
    x.current = (x.current + delta * 0.1) % 180;
    await drawCanvas(node, ctx => {
      ctx.fillStyle = '#148765';
      ctx.fillRect(x.current, 20, 20, 20);
    });
  }, props.running);
  return <Canvas ref={canvas} style={{ width: 200, height: 60 }} />;
}
```

- 回调参数为平台帧时间戳和相邻两次回调的时间差，单位均为毫秒。时间戳只用于计算时间间隔。macOS 上，页面可见但系统超过 100 毫秒没有送帧时，调度器用单调时钟补发一次回调。
- 首帧及恢复后的时间差为 0。页面隐藏或 `enabled` 为 false 时暂停。组件卸载后停止。已进入回调的异步任务需自行处理取消。
- 调度器等回调返回的 Promise 完成后才请求下一帧。回调抛错或 Promise 拒绝时，本轮调度停止并记录错误。
- 每次绘制通过原生组件协议发送一份 JSON 命令。包含封装字段的单次请求应小于 64 KiB。请在一次回调里画完所有图形。
- `CanvasContext2D` 支持 `fillRect`、`strokeRect`、`clearRect`、`beginPath`、`moveTo`、`lineTo`、`bezierCurveTo`、`arc`（弧度，可选逆时针）、`closePath`、`fill` 和 `stroke`。圆弧用三次贝塞尔曲线近似。
- `fillStyle` 和 `strokeStyle` 接受 `#RGB`、`#RRGGBB` 或 `#RRGGBBAA`，默认黑色。`lineWidth` 必须为正数，默认 1。文字、图片和像素读写尚未提供。

## 日期与时间选择

`DateTimePicker` 将系统日期和时间控件内嵌在 TSX 界面中，支持 macOS、iOS、Android、HarmonyOS 和 Web。它是受控组件：`value` 和 `onChange` 使用本地时区的 `yyyy-MM-dd HH:mm` 字符串，选择日期保留时间，调整时间保留日期。格式错误或不存在的日期会被拒绝。业务负责校验是否允许过去的时间。

```tsx
<DateTimePicker
  value={time}
  onChange={setTime}
  disabled={saving}
  accessibilityLabel="提醒日期和时间"
  style={{ width: 280, height: 184 }}
/>
```

设置明确的宽高，为系统日期与时间控件预留空间（建议至少 280 × 184）。控件使用平台外观与本地化；Web 使用浏览器的 `datetime-local` 控件。受控属性更新不会再次触发 `onChange`，卸载时释放事件回调。

## Liquid Glass

背景模糊也是独立样式：普通 `View` 可以直接设置 `style={{ backgroundBlurRadius: 20 }}`，不需要 `glassEffect`。样式对象写法、重置规则和各端实现见[背景模糊](../guides/ui/styles.md#背景模糊)。

`View` 的 `style` 支持 `glassEffect`、`glassEffectStyle`（`regular` 或 `clear`）、`glassEffectTintColor`（颜色字符串）和 `glassEffectInteractive`。将 `glassEffectInteractive` 设为 `true` 可启用系统的按压高光等交互反馈，支持 iOS 26+ 和 macOS 27+；macOS 26 保留静态玻璃效果。`disabled` 会关闭交互反馈。多个玻璃子视图可以放在 `glassEffectContainer: true` 的 `View` 中，并用 `glassEffectSpacing` 设置融合间距。色调和样式只作用于 `glassEffect` 表面；容器效果主要用于组合子视图。

原生效果要求 iOS 26 或 macOS 26。较早系统、Android、HarmonyOS 和 Web 在 `glassEffect: true` 的表面上自动提供降级：浅色背景 `#f2f5facc`、深色背景 `#20242bcc`，节点 `opacity: 0.88`，`backgroundBlurRadius` 为 regular 20、clear 12（布局单位）。`glassEffectContainer` 仅分组，不会添加第二层降级背景。

三个字段分别以业务显式值为准，未设置的字段才补默认值。`opacity: 0`、`backgroundBlurRadius: 0`、`backgroundColor: "transparent"` 都是有效覆盖；深色模式优先使用 `dmBackgroundColor`。移除或关闭 `glassEffect` 后默认降级随之移除，业务设置的样式保留。

性能例外：Android 8–11 不自动开启默认模糊，只补背景色和透明度；业务显式设置正数 `backgroundBlurRadius` 时继续提供兼容模糊。Android 12+ 硬件绘制采用 GPU 显示列表和 RenderEffect，不再生成背景采样位图。

`View` 的 `backgroundBlurRadius` 只模糊背景，文字和子视图保持清晰。Web 使用 CSS `backdrop-filter`；Android 12+ 的硬件 Canvas 复用背景 GPU 显示列表并使用 `RenderEffect.createBlurEffect`，旧系统和软件 Canvas 使用滤波降级；iOS/macOS 使用系统材质，HarmonyOS 使用 ArkUI 背景模糊强度近似，因此各端半径视觉不保证逐像素一致。背景模糊设为 0 时关闭模糊。原生 Liquid Glass 可用时仍使用系统玻璃，不叠加默认降级；显式背景色和透明度照常生效，不透明背景可能遮住原生玻璃。

## 公共事件

| 事件 | 适用场景 | 说明 |
| --- | --- | --- |
| `onClick` | 点击 | 用户激活节点时调用 |
| `onLongPress` | 长按 | 触发平台长按时调用 |
| `onLayout` | 布局完成或变化 | 返回相对父节点的目标 frame |
| `onTouchDown`、`onTouchMove`、`onTouchUp`、`onTouchCancel` | 手势处理 | 支持捕获阶段和冒泡阶段 |
| `onBackPress` | 返回键处理 | 返回 `true` 表示消费该事件 |

触摸事件含 `target`、`currentTarget`、`eventPhase`、坐标和 `pointerId`。在回调中同步调用 `stopPropagation()` 停止框架事件传播。滚动交接由 `touchAction` 控制。完整分发顺序和滚动仲裁见[事件与手势](../guides/ui/interactions.md)。

## 页面与状态

页面使用 `definePage(name, component)` 导出，再由 `anseronui.config.json` 登记。组件内可使用 `useState`、`useReducer`、`useRef`、`useEffect`、`useMemo`、`useCallback`、`createContext`、`useContext` 和 `useServices`。

常用接口：

- 页面导航使用 `useRouter()`。见[页面路由](../guides/navigation/routing.md)。
- 页面隐藏时暂停工作使用 `usePageEffect()`。见[页面生命周期](../guides/navigation/page-lifecycle.md)。
- 延迟任务使用 `setTimeout`、`clearTimeout` 或 `useTimers()`。见[计时器](../guides/navigation/timers.md)。
- 原生服务使用 `useServices()`。见[标准系统服务](../guides/services/native-services.md)。
- 文本内容尺寸使用 `useTextMeasurer()` 或 `useServices().measureText()`。见[文本尺寸测量](../guides/ui/text-measurement.md)。

## 资源与媒体

图片和视频可以使用 `asset://`、本地资源或网络 URL。`asset://` 当前按文件名解析。新工程的原生宿主从 `assets/` 加载资源。Web 工程从公共目录的 `assets/` 加载资源。自定义 `web.publicDir` 时，需要把 Web 资源放入该目录。

自动播放、编解码器、网络访问和系统权限由平台控制。媒体加载失败时，使用 `onError` 提供可恢复的界面状态。

## 相关文档

界面：

- [样式](../guides/ui/styles.md)
- [事件与手势](../guides/ui/interactions.md)
- [动画](../guides/ui/animations.md)
- [组件组合](../guides/ui/component-composition.md)
- [虚拟列表](../guides/ui/virtual-list.md)

页面：

- [路由](../guides/navigation/routing.md)
- [生命周期](../guides/navigation/page-lifecycle.md)

能力：

- [系统服务](../guides/services/native-services.md)
- [原生扩展](../guides/services/native-extensions.md)

限制见 [TypeScript 与 TSX](typescript.md)。全部目录见[文档](../README.md)。
