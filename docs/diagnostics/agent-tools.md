# 页面检查与交互测试

新建应用的 `AGENTS.md` 指向 TSX 开发和页面调试指南。让 AI 修改代码时，先说明哪些行为必须保持，再给出检查方法。例如，可以把下面的任务交给编程助手。

> 把首页的「打开详情页」改成「查看详情」。先查询 Button 的属性，保留按钮的 testID、路由参数和计数规则。修改后检查首页并运行交互测试。报告失败项和未验证的部分。

在已安装依赖的应用根目录执行命令。在框架仓库将 `npx anseronui` 换成 `npm run anseronui --`。

```sh
npx anseronui describe Button --json
npx anseronui check --page home --json
npx anseronui verify --page home
```

要逐步查看交互过程，运行 `npx anseronui simulate flows/home.flow.yaml`。更多用法见[验证交互场景](#验证交互场景)。

`describe` 读取当前 SDK 的公开类型。省略名称可列出导出。平台声明和契约示例用于选择 API，运行结果以对应版本的测试报告为准。

`check` 默认检查配置、页面入口、TypeScript、TSX 和部分共享运行环境限制。用 `--target ios` 指定平台，用 `--file` 或 `--page` 限定入口，依赖仍参与检查。用 `--config-only` 保留原有配置检查。`typecheck` 继续检查整个应用的 tsconfig。静态分析无法覆盖所有 scriptc 限制，请构建并运行实际目标。退出码 0 表示通过，1 表示检查失败，2 表示用法或环境错误。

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

用 `npx anseronui simulate --page home` 单独查看首页。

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

## 布局与无障碍诊断

在 Debug 会话中使用 `inspect sessions` 获取页面 ID，然后查看问题和最近 20 个快照之间的几何差异。

```sh
npx anseronui inspect layout --pager PAGE --issues
npx anseronui inspect accessibility --pager PAGE --issues
npx anseronui inspect diff --pager PAGE --before 12 --after 13
```

遮挡、文本截断和点击面积属于启发式提示。结合面板问题列表、宿主实际像素和平台辅助功能检查。

## 用 Lean 验证页面和业务函数

安装 elan 后执行 `elan toolchain install leanprover/lean4:v4.33.1`。也可以把同版本的 `lean` 放在 PATH。普通 `check` 和构建不依赖 Lean。

```sh
npm run prove
npm run prove -- --page home --framework
npx anseronui prove --file src/pricing.ts --json
```

新模板内置 `prove` 脚本。已有应用升级 SDK 后可直接用 `npx anseronui prove`。命令先跑静态检查，再对选择的文件及本地依赖生成证明。省略范围会扫描配置的页面和源码目录。整个过程不执行页面、网络请求或回调，无需设备。

| 要验证的问题 | 在应用中怎么做 |
| --- | --- |
| 函数对指定范围内的所有输入都满足要求吗？ | 用 [`@requires` 和 `@prove`](#给业务逻辑写性质) 写出输入范围和返回条件，运行 `npm run prove` |
| 连续操作后页面状态是否仍然合法？ | 给[页面状态](#页面状态)写 `@invariant`，运行 `npm run prove` |
| 订阅、计时器等资源在退出时是否释放？ | 对含有[受支持资源](#检查资源是否释放)的代码单独运行 `npm run prove -- --memory --strict` |
| 此次 TSX 转换是否保留组件结构？ | 运行 `npm run prove`，按[编译模式](#如何判断结果)查看结果 |
| 已安装的 SDK 是否通过框架模型校验？ | 运行 `npm run prove -- --framework`，查看[模型假设与范围](#怎样判断证明覆盖范围) |

### 业务契约与持续集成

新建应用在根目录保存 `business.contracts.json`。先写业务要求，再让 AI 生成契约和实现。以首页计数器为例。

```json
{
  "version": 1,
  "minimumCoverage": 100,
  "rules": [{
    "id": "counter.increment",
    "requirement": "输入为 0 到 1000000 的整数时，计数器每次恰好增加 1。",
    "file": "src/pages/home.tsx",
    "name": "increment",
    "signature": "function increment(value: number): number",
    "requires": ["value >= 0 && value <= 1000000"],
    "ensures": ["result > value && result === value + 1"]
  }]
}
```

1. 运行 `npm run --silent contracts:draft`。将 `contracts.draft.rules` 里的新条目合并到清单。草稿根据 AST 提取签名，保留现有契约，留空待确认的业务要求。该命令只读。
2. 为每个函数填写唯一的 `id` 和 `requirement`，从需求推导 `requires` 和 `ensures`。逐项核对正常输入、边界和异常分支。需要状态归纳时，可用 `tags` 数组逐行填写 `@initial`、`@invariant` 等完整注解。
3. 运行 `npm run contracts:write`。命令依次生成 `@requires`、`@prove result => …` 和 `tags`，只写入没有 JSDoc 的匹配函数。已有注释需手动合并。检查源码差异。此步不运行 Lean。
4. 运行 `npm run --silent prove:ci`。检查退出码、`contracts.targets`、`coverage.business.contracts` 和 `diagnostics`。用反例修复实现，保留回归用例并重新验证。最后运行 `npm run verify`。

已有应用可用 `npx anseronui prove --draft`、`--write-contracts` 和 `--ci`，分别对应上述三个脚本。首次接入时把 `contracts.draft` 保存为清单，补全后再生成注释。常规 `prove` 支持按文件调试，CI 模式只接受全应用检查。

**覆盖率** 等于符合清单且证明通过的业务函数数除以纳入检查的声明数。检查范围是 `src`、配置的页面、源码目录及其本地依赖。统计顶层函数、直接绑定的箭头函数和函数表达式、顶层类与对象中的方法。未标注且直接返回 JSX 的大写组件单独列在 `contracts.ui`。把回调、组件和方法里的业务逻辑提取成具名顶层函数。嵌套函数、动态调用和所有执行路径的覆盖情况无法由这个比例表示。

`minimumCoverage` 为 1 到 100 的整数。默认 100。即使降低门槛，已登记的规则也必须全部通过。空清单、目标缺失、签名或注释漂移、未核验的定理均无法通过。TSX 证书不计入业务覆盖率。

**保护既有规则** 在独立 npm 应用中提交清单和 package-lock.json。生成的 GitHub Actions 在 PR 中从目标分支提取清单。用 `npm run prove:ci -- --baseline 文件路径` 可在本地复现。允许新增规则和追加 `ensures`，拒绝降低门槛、删除原有保证或改变其他已登记字段。变更需求、移除模板样例或重命名时需单独审查并更新可信基线。普通 push 和未传基线的本地检查只对照当前清单。请保护主分支并审查工作流、脚本与清单变更。

工具会拒绝明显的占位条件。它无法从自然语言判断形式化条件是否充分，也无法证明不同写法语义等价。检查者需核对参数类型、调用方前提、业务边界和遗漏的需求。

### 验证跨模块翻译证书

把需要单独核验的计算放进具名顶层函数。例如，在 `src/amount.ts` 中定义金额翻倍规则。

```ts
/** @prove result => result === x + x */
export function twice(x: bigint) { return x + x }
```

```sh
npm run prove:certify -- --file src/amount.ts --json
```

已有应用可用 `npx anseronui prove --certify --file src/amount.ts --json`。命令以选定文件中的契约为入口，沿导入和别名重新检查依赖函数、调用前提和后置条件。查看 `proofs[].ts2lean.certificate` 的 `kernelChecked`、源码摘要和定理映射。`ts2lean.leanModule` 指向本次生成的可导入 `.olean` 文件。

要让 CI 强制检查某个函数，在 `business.contracts.json` 对应规则中加上 `"certify": true`。运行 `npm run prove:ci` 后，普通业务证明和翻译证书都须通过。查看 `coverage.business.certificates` 和 `contracts.targets[].certificate`。带 `--baseline` 的检查允许增加证书要求，禁止取消已有要求。

SDK 要求支持 `defineRules`、符号规则和模型规则的 ts2lean 版本。Lean 从规范化的类型化表达式开始证明执行结果与生成的函数一致。TypeScript 解析、符号绑定和表达式提取仍需信任。

单独验证时可显式传入 `--proofs trusted.json`。JSON 对象以 `src/amount.ts#twice#0` 这类键指定应用相对路径、函数名和从 0 开始的后置条件序号，值为 Lean 策略代码。只加载审阅过的文件，策略可以执行代码。CI 不自动加载它。

#### 带扩展证书能力的 TSLean 构建

先看 `coverage.business.certificates.providerFeatures`。本地开发版可通过以下命令检查首页安全整数、合并入口证明、验证事件序列或资源配对。请按实际文件和函数名选择命令。缺少显式请求的能力会报错。

```sh
npm run prove:certify -- --file src/pages/home.tsx --compose
npm run prove:certify -- --file src/events.ts --induct step=init
npm run prove:certify -- --file src/session.ts --resource take=drop
```

| 能力 | 实际检查的范围 |
| --- | --- |
| `safeInteger`、`data` | `number` 参数和运算结果限安全整数，除法须整除。支持普通记录、元组和稠密标量数组。下标越界、溢出和不受支持的分数无法获证 |
| `iteration` | 单整数变量的 `while` 需要 `@invariant` 和 `@decreases`。单参数直接尾递归用参数作为下降量。首条后置条件给出候选返回值。Lean 证明终止和退出结论 |
| `composition` | `--compose` 重新导入本次核验的模块。查看 `coverage.business.certificates.composition` 中的合取定理和 `Combined.olean` |
| `region` | 局部标量字段的别名读写。显式指定的同文件资源声明须满足无参申请新句柄、单参同步释放、操作不抛错。检查多个别名是否恰好释放一次 |
| `settled` | 单个标量 Promise 的 `try`、`await` 与无绑定 `catch`，以及条件抛错。不覆盖挂起任务、任意回调或并发调度 |
| `events` | 从无参初始函数出发，验证同步的 `step(state, event)` 对任意有限串行事件序列保持前提。事件限布尔值或 `bigint` |
| `lowering` | 在普通 `prove` 的 `coverage.compiler.lowering` 查看 TSX 源描述符树和独立解码的目标栈指令是否一致。信任两侧提取、模板解码和共享操作符表 |

三个开关只用于单独的 `--certify` 检查。业务 CI 的 `certify: true` 仍要求常规证明也能覆盖该函数。请在 CI 和开发机上使用同一构建。

### 用报告指导修复

新建应用的[首页计数器](../getting-started/pages.md#首页)有一个 `increment` 函数。`@requires` 把输入限定为 0 到 1,000,000 之间的整数，包含两端。`@prove` 要求返回值比输入恰好多 1。

在应用根目录运行以下命令，先检查退出码，再查看 JSON 报告。

```sh
npm run prove -- --page home --json
```

1. 在 `proofs` 中按 `name` 找到 `increment`。核对 `requires` 和 `claims` 是否仍符合需求，再看 `status`。即使 TSX 校验通过，也要单独确认业务条目存在且为 `verified`。
2. 如果该项为 `failed`，按 `diagnostics` 中的文件、行号和错误码定位问题。可以保留注解，临时把 `return value + 1` 改成 `return value + 2`，再次运行命令。看到 `LEAN_FAILED` 后，把实现改回 `+ 1`。
3. 在 `coverage` 中查看未覆盖的函数和模型假设。修复后重跑同一命令，再运行 `npm run verify` 检查按钮和路由。缺少 Lean 或遇到不支持的语法时，把对应项列为未验证。

### 检查资源是否释放

```sh
npm run prove -- --memory
npx anseronui prove --memory --strict --file src/useUpdates.ts --json
```

`--memory` 单独验证资源生命周期。普通 `prove` 继续验证 TSX 和业务性质。两种模式都能加 `--framework` 重验 SDK 模型。

```ts
import { useEffect, useServices } from 'anseronui/ui';

export function useUpdates(enabled: boolean) {
  const services = useServices();
  useEffect(() => {
    if (!enabled) return;
    const stop = services.page.subscribe(() => {});
    return stop;
  }, [enabled]);
}

/** @resource close */
declare function openChannel(): { close(): void };

export async function send(input: Promise<void>) {
  const channel = openChannel();
  try {
    await input;
  } finally {
    channel.close();
  }
}
```

- 自动识别框架定时器、订阅和 `watchPosition`。在内联 `useEffect` 或 `usePageEffect` 中返回清理函数。普通函数须在退出前释放。业务工厂返回无参释放函数时标 `@resource`，返回带释放方法的对象时标 `@resource 方法名`。这些声明是调用方依赖的契约。
- 验证器按声明区分句柄，跟踪 `const` 别名、分支、提前返回、申请失败、显式抛错、无绑定的 `catch` 和 `finally`。直接等待 `Promise<T>` 参数会检查履行和拒绝两条路径。Lean 验证任意有限次完成生命周期后没有遗留句柄，或核实报告中指定的失败路径。
- 对符合条件的同步顶层函数，工具还用 ts2lean 的 `resourceLifecycle` 检查单个 DOM `setTimeout` 是否释放。该模型允许重复取消。框架会单独检查重复释放、别名和异常路径。以外层 `status` 为准。
- 查看 `proofs[].paths` 的行号与事件。反例的 `witness.index` 从 0 开始。`RESOURCE_LEAK` 表示退出仍持有，`WRONG_HANDLE` 表示取消了其他句柄，`DOUBLE_RELEASE` 和 `USE_AFTER_RELEASE` 表示释放后再次操作，`RESOURCE_ESCAPE` 表示句柄或捕获它的闭包离开作用域。即使宿主支持重复取消或页面销毁兜底，模型仍要求当前作用域恰好释放一次。
- 反例或零份证书会使命令失败。未支持的循环、动态调用、跨回调转移或超过 128 条路径的分析会报告 `UNSUPPORTED_RESOURCE`。部分覆盖时默认告警，`--strict` 会失败。用 `coverage.resources` 查看已验证、反例和未支持数量。`complete` 仅针对识别出的资源作用域。
- 分支采用保守近似，反例可能包含实际不可达的分支。模型信任 AST 提取、稳定的普通绑定、原子申请、不会抛错的释放和原生读取回调注册、Promise 最终结算及框架执行清理。它不检查任意第三方 API、无限等待、缓存增长、原生内存或实际 GC 回收。

#### 检查对象滞留和峰值句柄数

将以下函数保存为 `src/owner.ts`，运行 `npm run prove -- --memory --strict --file src/owner.ts --target-object item --max-live 1 --json`。

```ts
export function run(item: { n: bigint }) {
  const t = setTimeout(() => item.n, 1);
  clearTimeout(t);
}
```

- `--target-object item` 用 `heapReachability` 检查退出时建模的根是否仍能到达参数对象。将函数体换成 `return { item }` 会报告 `OBJECT_RETAINED`。
- `--max-live 1` 用 `capacity` 检查同时持有的句柄数。把上限改成 0 会报告 `CAPACITY_EXCEEDED`，即使最后已清理定时器。

两个选项可分别使用，作用于指定文件的每个具名顶层函数。参数不存在或显式请求的检查不受支持时，命令失败。原有资源检查仍会执行。按 `coverage.resources.byModel` 查看各项结果。这些检查不推断真实 GC 时机、进程内存占用或所有宿主引用。

#### 跨回调和批量清理

用 `useRef` 保存跨渲染的资源。在同一个组件的空依赖 Effect 中注册清理。异步操作恢复后，先检查组件仍然存活。

```ts
import { useEffect, useRef } from 'anseronui/ui';

/** @resource */
declare function watch(): () => void;

export function useUpdatesAfter() {
  const live = useRef(true);
  const handles = useRef<Array<() => void>>([]);
  useEffect(() => () => {
    live.current = false;
    for (const stop of handles.current) stop();
    handles.current = [];
  }, []);
  return async (ready: Promise<void>) => {
    await ready;
    if (!live.current) return;
    handles.current.push(watch());
  };
}
```

| 模型 | 支持的形式 | 重点诊断 |
|---|---|---|
| `ref` | 初始值为 null，直接替换前取消旧句柄，卸载时取消当前句柄 | `REF_OVERWRITE`、`MISSING_CLEANUP` |
| `collection` | 数组 push、Set.add、Map.set。Map 写入前用 `if (map.current.has(key)) return`。清理时用 for-of 逐项释放，Map 遍历 values()，然后 clear() 或赋空数组 | `COLLECTION_RETAINED`、`MAP_OVERWRITE` |
| 异步恢复 | 在最近一次 await 和注册之间检查 `if (!live.current) return`，卸载清理先置 false | `LATE_REGISTRATION` |
| `recurring` | Effect 中声明局部计时器编号，首次调度与同步回调都将 setTimeout 结果写入同一变量，清理取消最新编号 | `POLL_NOT_CANCELLED` |
| `capture` | 同文件模块变量、单例字段和容器写入的闭包，跟踪局部别名与间接捕获。支持 Effect 清理将同一单例字段置 null | `ROOT_CAPTURE` |

按作用域查看 `proofs[].sites`，按模型查看 `coverage.resources.byModel`。同一个 ref 的多个注册点合并检查。集合模型假设每次注册产生独立句柄，写入和释放同步且不会重入。异步模型假设串行回调和一次挂载周期。传给未知函数的回调可能延迟执行。未覆盖所有事件调度、重挂载代际、复杂别名和所有跨模块根引用。引用图只描述当前写入所产生的路径。

#### 所有权转移与缓存

```ts
/** @resource close */
declare function openChannel(): { close(): void };

/** @consumes close */
function dispose(channel: { close(): void }) {
  channel.close();
}

function run() {
  const service = { channel: openChannel() };
  dispose(service.channel);
}

/** @capacity 64 */
const cache = new Map<string, string>();
function remember(key: string, value: string) {
  if (cache.size >= 64) return;
  cache.set(key, value);
}
```

- `@consumes` 接受一个释放函数。`@consumes close` 接受带 close 方法的对象。函数体可见时，检查它直接同步释放该参数。支持工厂返回、单个不可变字段的局部 Service 对象和直接移交。外部声明需要调用方确认契约。转移后原所有者不能再次释放。
- `@capacity N` 适用于空的 const Map、Set 和数组。支持写入前达到上限就返回，或仅在小于上限时写入一项。数组检查 length。容量按条目数计算。无保护的插入按每次都能新增一项建模，报告 `CACHE_LIMIT` 时需核对键是否可能重复。动态别名和未知修改会阻止证明。

#### 证明边界

词法路径的 `Ownership.Matches` 证书核对声明槽位、别名、读取、释放和逃逸降为事件序列后的执行结果，适用于任意初始资源表。分支提取、声明解析以及其他模型的结构识别仍由 TypeScript 分析器负责。

加 `--framework` 后，查看 `framework.nativeResources`。SDK 检查 Core、Web、C 传输层及 Android、iOS、macOS、HarmonyOS 的关键源码片段和顺序。Lean 证明抽象请求在完成、取消或销毁时只结算一次，并检查成功传输的缓冲区移交和释放。它依赖正常关闭和串行交付，不覆盖原生完整控制流、崩溃或第三方插件实现。

### 给业务逻辑写性质

在顶层函数上写 JSDoc。默认使用随 SDK 安装的 [ts2lean](https://www.npmjs.com/package/ts2lean)。下面的函数在任何合法库存和出库量下都不会返回负数，也不会增加库存。

```ts
/**
 * @requires stock >= 0 && stock <= 1000000
 * @requires requested >= 0 && requested <= 1000000
 * @prove result => result >= 0 && result <= stock
 * @prove result => requested > stock || result === stock - requested
 */
export function remaining(stock: number, requested: number): number {
  return requested > stock ? 0 : stock - requested;
}
```

每条 `@prove` 都必须成立。箭头左侧的参数代表返回值，可以换名。验证器从函数体生成证明义务，不执行应用代码。原生契约还支持 `bigint`、`@pure`、`@modifies` 和带 `@invariant`、`@decreases` 的受支持循环。具体语法和模型见 [ts2lean 文档](https://www.npmjs.com/package/ts2lean)。

普通契约默认直接提交源码。状态转移和页面更新器在证明目录中适配。普通函数调用同文件的 reducer 时，验证副本会屏蔽被调用方的状态契约，让验证器按原函数体检查调用，包括事件域外的输入。归纳验证仍单独检查状态契约。原始文件保持不变。单个定长数组和展开后的符号变量总数各自最多 64。Promise 数值域直接由 ts2lean 检查。不能建模的输入报告失败，SDK 不会自行生成 Lean 证明重试。

| 注解 | 含义 |
| --- | --- |
| `@domain min max` | 所有数字输入共用的整数闭区间，默认是 JavaScript 安全整数范围。状态机的数字状态也必须始终在此范围内 |
| `@requires expr` | 普通函数的调用前提，可以写多条。调用方须保证它们成立。ts2lean 拒绝空成立的结论。旧引擎不单独检查前提可满足性 |
| `@length N` | 每个数组参数恰有 N 个元素，N 在 0 到 64 之间。也可以用元组声明长度 |
| `@unroll N` | `for`、`while` 和递归的展开预算，旧注解默认 8，最大 32。原生箭头契约未指定时使用 ts2lean 默认策略。Lean 必须证明执行不会越过上限 |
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

- 普通模式的 `proofs` 为每个含 JSX 的文件及每个标注函数列出结果。只有 `verified` 代表通过。缺 Lean、零项证明、未支持语法、证明失败或静态检查错误都会导致非零退出。`artifacts` 指向本次证明目录。证明输入副本和描述符表含源码内容，请按业务源码管理。
- 业务证书的 `model` 区分 `function`、`async`、`reducer` 和 `page`。`engine` 标明验证器。本地证书的 `theorem` 指向 `App.lean` 中的定理。`coverage.business.uncontractedDeclarations` 列出未单独声明契约的顶层具名函数声明。它不统计方法和箭头函数。
- `ts2lean.artifacts` 指向原始报告和生成文件。`ts2lean.status` 保留原始结论。遇到 `counterexample` 时查看 `witness` 和 `violation`。遇到 `unknown` 时检查展开预算和 Lean 日志。`vacuous` 表示没有输入满足前提。这三种情况都会使业务校验失败。
- `ts2lean.symbolic` 记录目标规则，`ts2lean.input` 区分原始文件 `source` 和状态转移等适配文件 `adapted`。带有 `@domain` 的乘法可由 `RuleCert.product_range` 证明。
- `extensions[].backend` 固定为 `defineRules`。模型证书的 `rules.violations` 列出已证明的违规目标，`rules.ok` 和应用 `ok` 一起决定能否通过。框架以固定源码摘要及有序定理清单核验已有 Lean 库。修改 SDK 模型时需要同时审阅两项摘要和模型假设。
- 每个含 JSX 的文件各有四条证书。根据 `mode` 区分默认编译 `default`、关闭优化 `plain`、启用调试 `devtools` 和调试时关闭优化 `devtools-plain`。失败时按文件名和模式查 `contexts.json`。
- 验证器分别读取源码和 `lowerTSX` 的实际输出。它核对标签、key、属性、子节点、表达式上下文、运行时导入、调试名称、模板和动态槽位。Lean 先证明任意有限描述符树编译成栈指令后保持结果，再核对本次输出与这套编译规则一致。key 按 JSX ABI 单独传递，模板静态字段允许提前构造。
- 加 `--framework` 会从已安装的 SDK 重新提取规则，核对生成文件及外围 AST，重验协议、Module、Hooks、列表、对象与异常、Promise 和任务调度、脏节点发现与增量渲染模型。结果在 `framework` 中单列。
- `extensions` 列出每组证明的扩展名、定理数和产物目录。`provider` 为 `ts2lean`，`providerVersion` 记录实际加载的 npm 包版本。扩展的 `verified` 表示 Lean 已核实所提交的定理。资源违规路径也能得到证明，此时对应资源的 `status` 为 `counterexample`，应用的 `ok` 为 `false`。

### 怎样判断证明覆盖范围

`coverage` 列出各模型的范围和假设。即使 `ok` 为真，`fullECMAScript`、`fullPromises`、`fullSharedMemory`、`fullHostScheduler`、`productionGraphComplete` 和 `fullTSXCompiler` 也会保持为假。它们标明当前工具无法给出的保证。

- TSX 校验依赖 TypeScript 解析、符号解析、描述符编码、模板解码和运行时 ABI。它只验证本次选择的文件。业务副作用、scriptc 后端和宿主画面仍需独立测试。
- 框架定理要求渲染是纯计算、依赖边和变更记录完整。Promise 模型按原子任务执行，嵌套 thenable 会继续排入微任务，回调内部的重入行为仍需单独验证。它无法判定业务回调一定释放资源、宿主取消一定成功或所有异步任务最终完成。
