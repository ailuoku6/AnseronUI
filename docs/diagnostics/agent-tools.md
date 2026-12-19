# 页面检查与交互测试

在已安装依赖的应用根目录执行命令。在框架仓库将 `npx anseronui` 换成 `npm run anseronui --`。

```sh
npx anseronui describe TextInput --json
npx anseronui check --page home --target ios --json
npx anseronui simulate --page home
npx anseronui simulate flows/home.flow.yaml
npx anseronui verify --affected
```

`describe` 读取当前 SDK 的公开类型。省略名称可列出导出。平台声明和契约示例用于选择 API，运行结果以对应版本的测试报告为准。

`check` 默认检查配置、页面入口、TypeScript、TSX 和部分共享运行环境限制。用 `--file` 或 `--page` 限定入口，依赖仍参与检查。用 `--config-only` 保留原有配置检查。`typecheck` 继续检查整个应用的 tsconfig。静态分析无法覆盖所有 scriptc 限制，请构建并运行实际目标。退出码 0 表示通过，1 表示检查失败，2 表示用法或环境错误。

## 用 Lean 验证页面和业务函数

安装 elan 后执行 `elan toolchain install leanprover/lean4:v4.33.1`。也可以把同版本的 `lean` 放在 PATH。普通 `check` 和构建不依赖 Lean。

```sh
npm run prove
npm run prove -- --page home --framework
npx anseronui prove --file src/pricing.ts --json
```

新模板内置 `prove` 脚本。已有应用升级 SDK 后可直接用 `npx anseronui prove`。命令先跑静态检查，再对选择的文件及本地依赖生成证明。省略范围会扫描配置的页面和源码目录。整个过程不执行页面、网络请求或回调，无需设备。

### 给业务逻辑写性质

在顶层函数上写 JSDoc。下面的函数在任何合法库存和出库量下都不会返回负数，也不会增加库存。

```ts
/**
 * @domain 0 1000000
 * @prove result >= 0 && result <= stock
 * @prove requested > stock || result === stock - requested
 */
export function remaining(stock: number, requested: number): number {
  return requested > stock ? 0 : stock - requested;
}
```

每条 `@prove` 都必须成立。`result` 表示返回值，参数指调用时的值。注解只接受支持的 TypeScript 表达式。验证器从函数体生成证明义务，不执行应用代码。

| 注解 | 含义 |
| --- | --- |
| `@domain min max` | 所有数字输入共用的整数闭区间，默认是 JavaScript 安全整数范围。状态机的数字状态也必须始终在此范围内 |
| `@requires expr` | 普通函数的调用前提，可以写多条。调用方须保证它们成立。前提互相矛盾会让结论空成立 |
| `@length N` | 每个数组参数恰有 N 个元素，N 在 0 到 64 之间。也可以用元组声明长度 |
| `@unroll N` | `for`、`while` 和递归的展开预算，默认 8，最大 32。Lean 必须证明执行不会越过上限 |
| `@initial expr` | reducer 的具体初始状态。页面直接读取 `useState` 初始化表达式 |
| `@invariant expr` | 初始状态及任意有限事件序列的每个前缀都要满足的条件 |
| `@prove expr` | 普通函数的后置条件，或 reducer 和页面每次更新前后的关系 |

#### 计算、对象与数组

支持 `const`、`let`、局部赋值、分支、提前返回、循环、递归和跨文件纯函数调用。被调用方须是可静态定位的顶层函数声明。验证器展开实际函数体。输入可以使用必填字段的普通记录、布尔值、字符串字面量联合、元组和定长数组。输入数据须保持不变，声明的结构须与实际值一致，不能依赖 getter、Proxy 或自定义迭代器。

```ts
/**
 * @domain 0 100
 * @length 3
 * @prove result >= 0 && result <= 30000
 */
export function invoice(lines: readonly { units: number; price: number }[]) {
  let total = 0;
  for (const line of lines) total += line.units * line.price;
  return total;
}
```

加减乘需要证明中间值安全。除以固定的 2 的幂时可保留精确二进制分数，例如 `value / 2`。其他整数除法须证明除数非零且整除，例如配合 `@requires n % 3 === 0` 使用 `n / 3`。取余符号跟随被除数。普通浮点舍入、分数下标、分数状态和任意精度小数未建模。数组下标必须在界内。

#### 订单和乱序响应

把所有状态写入收敛到一个纯 reducer。验证器以第一个参数为状态，第二个参数为事件。Lean 检查初始值和归纳步骤。事件历史长度没有上限。

```ts
type Search = { latest: number; value: number };
type Message = { kind: 'start' | 'response'; id: number; value: number };

/**
 * @domain 0 1000000
 * @initial { latest: 0, value: 0 }
 * @invariant state.latest >= 0
 * @prove result.latest >= state.latest
 * @prove event.kind !== 'response' || event.id === state.latest || result.value === state.value
 */
export function search(state: Search, event: Message): Search {
  if (event.kind === 'start' && event.id > state.latest)
    return { latest: event.id, value: 0 };
  if (event.kind === 'response' && event.id === state.latest)
    return { ...state, value: event.value };
  return state;
}
```

上例覆盖重复和乱序到达的事件。实际请求须按约定分配 ID，并把响应交给这个 reducer。验证器不会发送网络请求，也不证明所有响应最终到达、服务端幂等或其他代码从未绕过 reducer。

#### 异步函数

在异步函数中将外部结果声明为 `Promise<T>` 参数。验证器分别考虑成功和拒绝。可以在局部声明或返回语句中使用 `await`，用无参数 `catch` 处理失败，也可以使用纯箭头函数的 `.then` 和 `.catch`。未处理拒绝无法获得普通返回值的保证。

```ts
/**
 * @domain 0 100
 * @prove result >= 0 && result <= 100
 */
export async function discounted(response: Promise<number>, coupon: number) {
  try {
    const price = await response;
    return price < coupon ? 0 : price - coupon;
  } catch {
    return 0;
  }
}
```

#### 页面状态

给无参数组件添加 `@invariant`。组件声明一个 `useState` 后直接返回 JSX。将 setter 直接写在无参数事件处理器内。函数式更新器收到当前状态。读取渲染闭包的更新器还会考虑取值范围内的旧快照。

```tsx
import { Button, useState } from 'anseronui/ui';

/**
 * @domain 0 10
 * @invariant count >= 0 && count <= 10
 */
export function Quantity() {
  const [count, setCount] = useState(0);
  return <Button testID="add" title="+" onClick={() => setCount(n => n < 10 ? n + 1 : n)} />;
}
```

`event` 是从 0 开始的事件编号，按源码顺序对应报告里的 `events`。证明覆盖这些 setter 更新的任意有限排列，包括重复点击。多个 Hook、路由跳转、Effect、实际控件是否可点击和最终画面仍需交互测试。

### 如何判断结果

- `proofs` 为每个含 JSX 的文件及每个标注函数列出结果。只有 `verified` 代表通过。缺 Lean、零项证明、未支持语法、证明失败或静态检查错误都会导致非零退出。输出中的 `artifacts` 指向本次生成的 `App.lean`、描述符表、日志和报告。描述符表含源码内容，请按业务源码管理。
- 业务证书的 `model` 区分 `function`、`async`、`reducer` 和 `page`。`theorem` 指向 `App.lean` 中的定理。`coverage.business.uncontractedDeclarations` 列出未单独声明契约的顶层具名函数声明。它不统计方法和箭头函数。
- 每个含 JSX 的文件各有四条证书。根据 `mode` 区分默认编译 `default`、关闭优化 `plain`、启用调试 `devtools` 和调试时关闭优化 `devtools-plain`。失败时按文件名和模式查 `contexts.json`。
- 验证器分别读取源码和 `lowerTSX` 的实际输出。它核对标签、key、属性、子节点、表达式上下文、运行时导入、调试名称、模板和动态槽位。Lean 先证明任意有限描述符树编译成栈指令后保持结果，再核对本次输出与这套编译规则一致。key 按 JSX ABI 单独传递，模板静态字段允许提前构造。
- 加 `--framework` 会从已安装的 SDK 重新提取规则，核对生成文件及外围 AST，重验协议、Module、Hooks、列表、对象与异常、Promise 和任务调度、脏节点发现与增量渲染模型。结果在 `framework` 中单列。

### 怎样判断证明覆盖范围

`coverage` 列出各模型的范围和假设。即使 `ok` 为真，`fullECMAScript`、`fullPromises`、`fullSharedMemory`、`fullHostScheduler`、`productionGraphComplete` 和 `fullTSXCompiler` 也会保持为假。它们标明当前工具无法给出的保证。

- TSX 校验依赖 TypeScript 解析、符号解析、描述符编码、模板解码和运行时 ABI。它只验证本次选择的文件。业务副作用、scriptc 后端和宿主画面仍需独立测试。
- 框架定理要求渲染是纯计算、依赖边和变更记录完整。Promise 模型按原子任务执行，嵌套 thenable 会继续排入微任务，回调内部的重入行为仍需单独验证。它无法判定业务回调一定释放资源、宿主取消一定成功或所有异步任务最终完成。

## 验证交互场景

在 flows 目录创建 .flow.yaml 或 .flow.json 文件。页面名与配置一致，交互目标使用唯一 testID。

```yaml
page: home
steps:
  - snapshot: {}
  - tap: {testID: increment}
  - expect: {testID: count, text: "计数: 1（返回后保留）"}
  - diff: {}
```

`verify` 运行所有场景。`--page` 按页面过滤。`--affected` 根据 Git 工作区和依赖图选择场景，无法判断时执行全部。

模拟器自动挂载，使用 JS 参考运行时和估算文字尺寸。它会执行应用代码，请只加载可信工程。用 width、height、params 设置初值。每步只能有一个操作。

| 操作 | 参数 |
| --- | --- |
| tap、input、scroll、nativeEvent | testID 和对应的 value、x、y、event 等字段 |
| resize、show、hide、back、unmount | resize 传 width 和 height，其他传空对象 |
| advanceTime、settle | 毫秒数或空对象 |
| resolve、reject | service 使用 module.method，传 result 或 error |
| expect | testID 配合 exists、visible、text、value、props、frame，或全局 route、eventCount |
| snapshot、diff、trace | 空对象。diff 对比最近一次 snapshot |

services 字段可以按 module.method 提供固定返回值。模拟器会挂载目标页，保留被覆盖页面的状态，并在返回时恢复。eventCount 统计模拟器发送的交互次数。系统输入法、媒体、滚动惯性和原生设备功能需在目标平台复测。

在 Debug 会话中使用 `inspect sessions` 获取页面 ID，然后查看问题和最近 20 个快照之间的几何差异。

```sh
npx anseronui inspect layout --pager PAGE --issues
npx anseronui inspect accessibility --pager PAGE --issues
npx anseronui inspect diff --pager PAGE --before 12 --after 13
```

遮挡、文本截断和点击面积属于启发式提示。结合面板问题列表、宿主实际像素和平台辅助功能检查。
