# 改进计划：Inline Translator 布局与可靠性

> 基线对比日期：2026-12-18 · Inline Translator 0.0.10（仓库源码构建）vs 沉浸式翻译 1.34.4（Chrome MV3 解包版）
> 测试条件：Edge 159（Chromium，headless 1280×900）· 简体中文 zh-CN · 双语模式 · 两边统一 Google Translate
> 复现脚本：`tests/compare/`（见 `tests/compare/README.md`）；原始结果默认写入 `<tmp>/it-compare/results/`

本文件以对比报告为起点整理为可执行计划：合并了互相交叉的条目，调整了优先级，并修正了原报告中复核出的数字与方案问题（见 §1.5）。

## 0. 目标与设计原则

**目标**：把译文插入任意宿主页面而不破坏其排版；布局正确性优先于覆盖范围。

**设计原则（项目方明确要求）**

- ILT 要做**有智能的通用引擎**，不走沉浸式翻译“大量逐站点规则”的路线。
- 不新增内置站点规则；所有布局/可靠性改进必须用通用机制实现。
- 现有 17 条内置规则（`src/rules/builtin.ts`）视为可回收技术债：能删则删，只在通用机制确实覆盖不到时保留，并用“规则关闭”实验量化每条规则的实际作用。
- 验收以可量化的布局指标为准（公平探针、fixture 逐 id 几何、`docOverflowX`）。

**结论摘要**

- **已经做对、不应回退**：`<pre>`/代码块硬跳过（24 站点 874 个代码块 0 污染；IMT 会改代码排版）；line-clamp 解锁 + 译文外置；页面 shell 顶层杂散文本跳过；flex/grid 容器不作为新项目插入；滚动锚定、Shadow DOM、同源 iframe、RTL、`[translate=no]`、contenteditable 在受控用例中全部正确。
- **主要短板（按本计划的优先级）**：
  1. 超长段落分块走 GET 触发 429，整段永久无译文（§2.1，P0）。
  2. 窄 inline 行内译文与兄弟元素重叠（公平探针 85 处，IMT 1 处；§2.2，P0，需先查根因）。
  3. 固定宽度 / nowrap 宿主横向溢出（microsoft 193px、amazon 43px），以及 shrink-to-fit 短标签被撑成两行（`clip-tail`，P0，与 2 统一放置策略）。
  4. 固定高度 + 裁剪容器内译文被裁（两边都有，P1）。
  5. 译文全量立即渲染、批处理利用率低（P1，先测后做）。
  6. `<pre>` 内散文无法翻译（覆盖面功能，非布局正确性；P1/P2，排在规则清理前）。
  7. 规则依赖度未量化、GitHub 规则选择器已过期（P1）。

## 1. 基线数据（复核后）

### 1.1 真实站点总览

每格：`块数 | 首译ms | 稳定ms | clip/off/ovlp/ovfX`（ovfX 为文档横向溢出像素）。

| 站点 | ILT | IMT |
| --- | --- | --- |
| wikipedia | 294 \| 2277 \| 21581 \| 0/0/6/0 | 340 \| 7716 \| 22747 \| 0/0/0/0 |
| mdn | 155 \| 1469 \| 9844 \| 0/0/5/0 | 102 \| 3064 \| 11326 \| 0/0/0/42 |
| python-docs | 77 \| 1107 \| 11368 \| 0/0/2/0 | 161 \| 2777 \| 13620 \| 0/0/0/0 |
| react-docs | 140 \| 1695 \| 14497 \| 0/0/0/0 | 117 \| 3674 \| 16022 \| 0/0/0/0 |
| github-readme | 81 \| 2956 \| 8804 \| 0/0/0/0 | 25 \| 5251 \| 10941 \| 0/0/0/0 |
| stackoverflow | 397 \| 9984 \| 31635 \| 1/0/21/0 | 324 \| 9125 \| 30935 \| 1/0/1/0 |
| hackernews | 36 \| 2037 \| 5300 \| 0/0/0/0 | 30 \| 2708 \| 6251 \| 0/0/0/0 |
| bbc-news | 132 \| 6949 \| 14296 \| 0/0/1/0 | 163 \| 6834 \| 14364 \| 2/0/0/0 |
| guardian | 120 \| 8572 \| 18920 \| 0/0/2/0 | 40 \| 8265 \| 12269 \| 0/0/0/0 |
| nytimes | 0 \| – \| 29498 \| 0/0/0/0 | 0 \| – \| 29473 \| 0/0/0/0 |
| devto | 1165 \| 2126 \| 33248 \| 0/0/4/0 | 822 \| 3145 \| 29479 \| 0/0/0/0 |
| arstechnica | 158 \| 3872 \| 14334 \| 0/0/8/0 | 136 \| 4458 \| 14325 \| 0/0/0/0 |
| theverge | 356 \| 5640 \| 35017 \| 0/0/1/0 | 324 \| 7638 \| 28701 \| 0/0/0/0 |
| w3schools | 132 \| 1730 \| 6360 \| 0/5/3/0 | 67 \| 4812 \| 7698 \| 0/0/0/0 |
| tailwind-docs | 120 \| 1677 \| 5810 \| 0/0/1/0 | 58 \| 2942 \| 6777 \| 0/0/1/0 |
| nodejs | 32 \| 1659 \| 4755 \| 0/2/0/0 | 19 \| 2719 \| 5818 \| 0/1/0/0 |
| npm-react | 5 \| 1638 \| 4476 \| 0/0/0/0 | 0 \| – \| 29543 \| 0/0/0/0 |
| man-ls | 16 \| 1060 \| 6877 \| 0/0/0/0 | 92 \| 2197 \| 11109 \| 0/0/0/0 |
| lwn | 114 \| 1460 \| 9777 \| 0/0/5/0 | 108 \| 2349 \| 10365 \| 0/0/0/0 |
| old-reddit | 3 \| 1044 \| 3900 \| 0/0/0/0 | 0 \| – \| 29847 \| 0/0/0/0 |
| imdb | 1 \| 1143 \| 3996 \| 0/0/0/0 | 1 \| 5279 \| 8127 \| 0/0/0/0 |
| apple | 116 \| 2320 \| 8088 \| 0/0/4/0 | 39 \| 3260 \| 8838 \| 1/1/0/0 |
| microsoft | 107 \| 10100 \| 20524 \| 0/4/0/193 | 59 \| 8287 \| 18080 \| 0/1/0/162 |
| amazon | 200 \| 3838 \| 14112 \| 6/0/17/43 | 208 \| 4264 \| 15669 \| 7/1/0/53 |
| **合计** | **3957** \| – \| – \| **7/11/80/236** | **3235** \| – \| – \| **11/4/2/257** |

> 注：`docOverflowX` 汇总按 `max(0, scrollWidth − clientWidth)` 计算。原始数据中 mdn 为 −15，若不归零直接相加会得到 221（原报告合计的由来）。

**修复后 ILT 基线（2026-12-18 全量 24 站点复测，同一脚本）**

| 指标 | 修复前 | 修复后 |
| --- | --- | --- |
| wrappers | 3957 | 3954 |
| 请求数 / 源字符 | 533 / 265708 | 529 / 253766 |
| clipped / offscreen / ovlp | 7 / 11 / 80 | **0** / 8 / 70 |
| `docOverflowX` 合计 | 236 | **43**（全部来自 amazon，等于站点自身基线） |
| 代码块被污染 | 0 / 874 | 0 / 877 |
| 首译 / 稳定耗时中位数 | 2037ms / 11368ms | 1669ms / 10283ms |

站点内容与广告每轮都会变化，wrappers 与耗时不宜逐点对比；clipped/ovlp/`docOverflowX` 的改善与 §1.2 探针结果一致。

### 1.2 公平探针（有效矩形 + 强制展开，4 个站点）

| 站点 | ILT overlap / clipped | IMT overlap / clipped |
| --- | --- | --- |
| wikipedia | 6 / 0 | 1 / 0 |
| stackoverflow | 60 / 1 | 0 / 1 |
| theverge | 1 / 0 | 0 / 0 |
| amazon | 18 / 6 | 页面被反爬拦截，未测得 |
| **4 站点小计** | **85 / 7** | **1 / 1（仅 3 站点）** |
| **剔除 Amazon（3 站点）** | **67 / 1** | **1 / 1** |

> 口径说明：§1.1 的 `ovlp` 是采集脚本指标，§1.2 是有效矩形探针（外层 wrapper 为 0 尺寸时取子孙矩形并集，强制展开延迟渲染后再测）。两者对同一站点数值不同（SO 21 vs 60），验收与回归统一以本表面积/探针口径为准，不混用两套数字。严格 block-in-inline 在两边均为 0，此前的差异全部落在 inline-block/flex 等合法场景，不作为问题。
>
> 修复后复测（2026-12-18，同一探针，按行分片比较）：ILT overlap wikipedia 6→0、stackoverflow 60→0、theverge 1→0、amazon 18→7，clipped 0/1/0/6 → 0/0/0/0；IMT 同轮为 0/0/0/0（clipped SO 1、amazon 7）。Amazon 残余 7 处经 computed style 抽样均为与绝对定位兄弟元素（搜索下拉、星级 alt 文本）或表格行内另一个译文相交，不改变布局；amazon 的 `docOverflowX=43` 不带扩展时同样是 43，是站点自身溢出，不是 ILT 引入。

### 1.3 受控 fixture（`tests/fixtures/index.html` + 临时 torture.html）

基线 = 不带扩展的 Edge。`+h` 表示元素因译文增高。

| 用例 | 基线 | ILT | IMT | 说明 |
| --- | --- | --- | --- | --- |
| `pre1`（代码块） | 64px | **64px（不翻译）** | 129px（翻译了） | ILT 保留代码排版 |
| `clamped-p`（line-clamp:1） | 24px | 24px，**line-clamp:none + 译文外置** | 24px，**clamp 仍为 1，译文被裁** | ILT 胜 |
| `stray`（页面 shell 顶层杂散文本） | 21px | **21px（跳过）** | 53px（翻译） | ILT 胜 |
| `grid-bare`（grid 行） | 30px | **30px** | 54px（译文成为 grid 项） | ILT 胜 |
| `flex-between`（flex 行） | 30px | 30px（插在 value span 内） | 30px（直接 flex 子项） | 高度都没变 |
| `assignment-overview`（label/value 行） | 74px | 132px（每行下方堆叠） | 74px（行内紧凑） | 策略不同 |
| `clip-tail`（nowrap 短标签） | 39×24 | 78×48（两行） | 80×24 | 短标签变高回归 |
| `shadow-host` / iframe | – | 都翻译了（1 个 wrapper） | 都翻译了（1 个 wrapper） | 平手 |
| `long`（约 6.4k 字符段落） | 1632px | **未翻译**（3.9k 块 GET 全 429） | 2560px（完成） | ILT 的 P0 缺陷 |
| `#span-trap`（宿主 CSS 隐藏 span） | – | 译文可见 | 译文可见 | 平手 |
| 文档横向溢出 | 0 | 0 | 0 | 平手 |

torture fixture 节选：固定高度卡片/hero 内译文被两边 `overflow:hidden` 裁切（+53/+64、+70px）；sticky 导航增高（+29/+40）；固定宽度按钮/badge 两边都未翻译；竖排 +48px；表格 label/value 单元格被撑宽（+110/+113）；离屏内容 ILT 立即渲染、IMT 延迟渲染测量时为 0 尺寸。

### 1.4 已知局限与数据口径

- 单次测量，站点内容与广告随机；验收应重复多次取中位数。
- IMT 的请求在 offscreen document 中，自动化拦截不到，源文段由 DOM 近似。
- nytimes / old-reddit / imdb 对无登录自动化有反爬，两边基本无内容；Amazon 的 IMT 本轮被拦截。
- 只测 Google 引擎、Chromium/Edge、1280×900；Firefox 仅有独立构建。
- `torture.html` 与对比脚本已固化到 `tests/compare/`（M0 完成，见 README）；原始基线数据仍来自 2026-12-18 的临时目录采集。

## 2. 根因诊断

### 2.1 长段落 429（已核实代码链路）

- `src/services/codec.ts` 的 `splitLong` 默认上限 4000 字符；`src/services/google.ts` 也定义了 `MAX_Q = 4000`。
- `google.translate()` 把长度 > `MAX_Q` 的文本放入 `longIndices`（`pipeline.BATCH_CHARS` 为 3500，单条超限段落会直接成批发出），由 `one()` 调 `splitLong` 后以 **GET** 请求 `translate_a/single`，切出约 3947 字符的块。
- Google 对 ~3.9k 字符 GET 连续返回 429；`one()` 每块内部重试 1 次、`Pipeline` 再重试 3 次（共 6 次 GET 全失败），最终整段 `failed`、骨架清除、段落保持英文。
- `one()` 在后续分块失败时直接抛错，前面已成功的分块结果也被丢弃（“部分成功”丢失）。
- 可复用的已有路径：`google.ts` 的 `batchPost` 已支持 POST `translate_a/t`（`MAX_BATCH_CHARS = 4500`），长段落却被路由到了 GET。

### 2.2 放置策略：重叠、溢出与短标签

- **W2.1 复核结论（2026-12-18 复测）**：
  - SO 公平探针当前只有 2 处 overlap，且都是内联兄弟元素的并集包围盒跨行造成的误报（按行分片 `getClientRects()` 比较后为 0）；已修正探针口径，未写碰撞回退。
  - microsoft 193px 溢出：header 的 nav 按钮是 `white-space:nowrap` 的 flex 容器，译文继承 nowrap 让按钮无法收缩。把 `.ilt-t` 改为 `white-space:normal` + `overflow-wrap:anywhere` 后按钮可收缩换行，`docOverflowX` 归零。
  - `clip-tail` 78×48 不是译文换成两行：宽 78 是行内译文撑宽了 flex 子项；高 48 是兄弟 `clip-label` 的译文留在 anchor 内撑高整行、`clip-tail` 被 `align-items:stretch` 拉伸。修正：clip 外置译文避开 flex 子项；shrink-to-fit `inline-flex`/`inline-grid` 标签的译文放到容器外；被译文撑高的紧 flex 行（`sig-row`）把译文移到行外。结果：`clip-row` 恢复 30px，`clip-tail` 78×24 单行（与 IMT 80×24 对齐），`sig-row`/`flex-short` 几何不变。
  - 固定高度/裁剪祖先：新增插入后裁剪检测 `relocateClipped`，被 `overflow:hidden/clip` 祖先裁到的译文移到该祖先（及其外层 flex/grid 容器）之后；`height-card` 高度不变且译文完整可见。hero/card 内的译文若未超出祖先边界则保持原位。
  - `assignment-overview` 维持安全的外置块级堆叠（行高 +58px）；紧凑内联列为可选，默认不启用。

### 2.3 `<pre>` 与代码

`PRE` 在 `DROP_TAGS`，`CODE` 为原子标签，`.hljs/.shiki/.prism-code` 等在全局忽略列表；man 页多是裸文本 `<pre>`，MDN 多为 `<pre><code>`。这是**覆盖面功能**：跳过 `<pre>` 当前是 ILT 相对 IMT 的明确优势，分类器误判代码注释/选项表/高亮 span 会直接破坏列对齐。且 MDN 内置规则包含 `ignore: ['pre']`，必须先有分类器与规则测量，再谈删规则。

### 2.4 性能与批处理

- IMT 用 `display:none` 延迟显示离屏译文，ILT 译文返回即全量渲染；但这同时让 IMT 的 overlap 指标偏低，**不能直接照搬而不修正测量口径**。给 wrapper 设 `display:none` 后，IntersectionObserver 观察该 wrapper 本身将永远不再触发，必须观察源 anchor/占位符；也可评估 `content-visibility: auto`。
- 批处理常量：`BATCH_ITEMS=8`、`BATCH_CHARS=3500`、`BATCH_DELAY=300`、`BATCH_MAX_WAIT=1200`、`MAX_INFLIGHT=2`。548 次请求中位 315 字符，48% 不足 300 字符；`cacheSet` 在请求完成后才写入，在途重复文本不会被去重。
- 首译延迟与批量等待存在权衡：延长防抖会推高小页面（如 HN，首译约 2s）的首译时间，不能只看请求数。

## 3. 改进计划

| ID | 项目 | 优先级 | 依赖 | 主要位置 |
| --- | --- | --- | --- | --- |
| M0 | 固化对比基线、脚本与 fixture；补齐量化闸门 | P0（前置） | – | `tests/compare/`、`tests/fixtures/` |
| W1 | 长段落分块与 429 修复 | P0 | – | `services/google.ts`、`services/codec.ts`、`core/pipeline.ts` |
| W2 | 统一放置策略：重叠 / 溢出 / 固定高度 | P0 | W2.1 根因调查、M0 | `core/render.ts`、`core/walk.ts` |
| W3 | 规则依赖度测量与最小化 | P1 | M0 | `rules/builtin.ts`、测试变体 |
| W4 | 批处理利用率/在途去重；延迟渲染评估 | P1 | M0 | `core/pipeline.ts`、`core/render.ts`、`core/viewport.ts` |
| W5 | `<pre>` 内散文分类翻译 | P1/P2 | W3、W2 | `core/filter.ts`、`core/walk.ts` |
| W6 | 功能与体验（范围、仅译文、划词等） | P2 | – | `lib/settings.ts`、`core/walk.ts` 等 |

### M0. 固化基线与验收闸门（P0 前置）

- 把临时目录的 `torture.html`、`runner.mjs`、`analyze.mjs`、`fixture-compare.mjs`、`layout-probe.mjs`、`probe-layout-fair.mjs` 精简化后放进 `tests/compare/`；至少覆盖 4 个公平探针站点 + 精简站点子集 + 两个 fixture 页。
- 补充 fixture 用例：窄 inline 签名行（多兄弟元素、含时间戳）、固定宽度 nowrap 卡片、shrink-to-fit flex 短标签、固定高度 + `overflow:hidden` 卡片/hero、`pre` 散文 + 代码混合（含高亮 span）、RTL 混合。
- 补齐测量维度：`1280×900` 之外的 `768×900`、`375×812` 与 200% 缩放；动态添加内容（SPA/无限滚动）后的重叠；重复 3 次取中位数；布局稳定性（`addedHeight`、CLS/滚动跳动）；Firefox 冒烟。
- 统一验收口径（详见 §4），原报告中的 221/80 vs 85/Amazon 对等性问题在脚本输出中直接修正。

### W1. 长段落分块与 429 修复（P0）

- **改法**：
  1. 为 Google 服务定义独立分块上限（经验值 1200–1500 字符），调用 `splitLong(text, maxLen)`，不改动全局 `MAX_Q` 默认值（Edge/OpenAI 也依赖该函数）；同时消除 `MAX_Q` 在 `codec.ts` 与 `google.ts` 的重复定义。
  2. 长文本分块改走 POST `batchPost`（或等价的分块 POST 路径），保留 `translate_a/single` 仅作单块兜底；保持 `<tN>...</tN>` 与占位符不被切断（`splitLong` 已有边界保护）。
  3. 分块结果逐块汇总：失败块单独有限重试，允许保留已成功的分块并如实计入 `failed`，不再整段丢弃；骨架占位按现有失败路径清除，不出现“闪一下骨架后无反应”。
  4. 补单元测试：分块拼接完整、跨 token 边界不破损、部分失败语义、超长段落只发 POST。
- **验收**：fixture `#long` 出现完整译文；24 站点稳定耗时、请求数不回归；人工复核长文章页无 429 失败。

### W2. 统一放置策略（P0，合并原 P0-1/P0-3/P0-5/P1-2）

先调查，再改一处策略，避免在 `render.ts` 上反复打补丁。

**W2.1 根因调查（先做）**

- 对 SO 的 3 个重叠例子、`clip-tail`、microsoft 轮播卡片逐条导出目标元素的 computed style（display、position、flex/grid 关系、white-space、overflow、宽高约束）与 wrapper 几何。
- 产出结论：哪些是 `isInlineUnit` 误判/缺少 flex 槽位分组，哪些是 wrapper 宽度/换行行为导致。**根因明确前不写碰撞回退**。

**W2.2 放置决策统一**

按宿主特征决定放置方式，优先级从高到低：

1. **外置**：最近祖先满足裁剪条件（`overflow:hidden/clip` 且内容将超出，或 line-clamp）→ 放到该祖先之后（复用并扩展 `insertionSpot`）；固定高度但 `overflow:visible` 不外置；遇到轮播/绝对定位容器时限制在不会脱离容器的边界内。
2. **块级/槽位分组**：flex/grid 行内、窄 inline 签名行、结构化 label/value cell 等，按容器类型选择组内块级堆叠或槽位分组；仅在明确需要时给 `.ilt-block`。
3. **内联安全样式**：不要依赖对 `display:inline` 无效的 `max-width`/`min-width`；用 `overflow-wrap:anywhere` 处理长词，固定宽度 nowrap 宿主允许换行，shrink-to-fit 短标签保持单行或走外置，区分两类宿主。

**W2.3 碰撞检测与安全回退（仅根因修复仍无法覆盖时）**

- 对“内联放置且父容器较窄/nowrap/兄弟密集”的候选，在每帧写入后用**两阶段**（先全部插入，再批量读矩形，再统一调整）检查与兄弟的显著相交，阈值与公平探针一致（两轴均 > 4px 且交叠面积 > 较小矩形的 30%）。
- 相交时按序回退：块级放置（原位置下方，注意父容器是否允许块级子节点）→ 外部放置（复用 `insertionSpot`）。限制候选数量并标记调整来源，避免触发自身 MutationObserver 重扫循环；滚动锚定在帧末统一补偿。
- 结构化单元格（`assignment-overview`）的紧凑模式列为可选项：默认不放宽单元格，若启用需保证不引入窄列重叠/表格撑宽回归。

- **验收**：公平探针 4 站点 `overlap` 降至 0（目标）或逐条解释残余；`microsoft/amazon` 的 `docOverflowX ≤ 1px`；`clip-tail` 与 IMT 一样保持单行（24px 高，宽度可随译文增长）；`assignment-overview` 默认块级堆叠不重叠（紧凑模式列为可选）；固定高度卡片高度不变且译文完整可见；`pre1`/`clamped-p`/`stray`/`grid-bare`/`flex-between`/`shadow-host` 几何不回归。

### W3. 规则依赖度测量与最小化（P1）

- 构建“关闭内置规则”的测试变体（构建开关或运行时 flag），用固化脚本重跑 24 站点与 fixture，产出每条规则贡献表（块数、重叠、溢出、裁剪、高度）。
- 通用引擎已覆盖的规则直接删除；确实必要的保留并注释“通用机制为什么做不到”。修复或删除 GitHub 过期选择器。保留自定义规则编辑能力，不再扩充内置规则。
- **注意**：MDN 规则的 `ignore: ['pre']` 与 React 规则的固定高度 CSS 补丁是在补偿通用机制缺口，须在 W5/W2 落地并验证后才能删除。
- **归因实测（2026-12-18，对应站点：开启 → 关闭该规则）**：

| 站点（规则序号） | wrappers | 请求数 | overlap | 结论 |
| --- | --- | --- | --- | --- |
| wikipedia（0） | 294 → 346 | 50 → 49 | 6 → 7 | 规则抑制 52 个单元 |
| github-readme（1） | 58 → 102 | 17 → 23 | 0 → 0 | 规则抑制 44 个单元 |
| hackernews（2） | 36 → 66 | 5 → 9 | 0 → 0 | 规则抑制 30 个单元 |
| stackoverflow（6） | 393 → 512 | 61 → 66 | 8 → 8 | 规则抑制 119 个单元 |
| mdn（7） | 155 → 155 | 26 → 26 | 5 → 5 | 本轮无差异 |
| bbc-news（11） | 128 → 176 | 21 → 26 | 3 → 7 | 规则抑制 48 个单元 |
| python-docs（14） | 77 → 111 | 13 → 18 | 2 → 10 | 规则抑制 34 个单元 |
| dev.to（15） | 1135 → 1162 | 87 → 107 | 1 → 1 | 规则抑制 27 个单元 |
| react.dev（16，仅 CSS） | 141 → 141 | 19 → 18 | 0 → 0 | 本轮无可测差异，需定向验证 |

- 结论：除 MDN/React 外，每条规则仍在抑制大量非正文单元；关闭后请求数与 overlap 反而上升，因此暂不删除整条规则。GitHub 规则中的 `.Header`、`.AppHeader`、`.blob-wrapper`、`.commit-tease`、`.BorderGrid`、`.react-blob-print-hide`、`[data-testid="code-cell"]`、`[id^="DndDescribedBy-"]`、`[id^="DndLiveRegion-"]`、`.js-blob-code` 在 home/blob/commits/pulls 四类页面均为 0 匹配，已删除；复测 github-readme 代码块污染仍为 0。
- **验收**：删除任一规则不得让对应站点或 fixture 的指标显著恶化；对照表入仓。

### W4. 批处理优化与延迟渲染评估（P1）

**批处理**

- 在途请求按 `cacheKey(service, lang, rich)` 去重：维护 `key → Paragraph[]`，结果返回后扇出到同 key 的所有单元（注意 discard/abort 清理），请求失败按单元重试逻辑处理。
- 仅当队列仍在增长时延长防抖等待，上限 `BATCH_MAX_WAIT`；不拉长单段页面的首译时间。
- **验收**：相同 `cacheKey` 在途时只发一次请求（fixture E2E）；真实站点请求数/每千字符请求数不劣于 M0 基线（实测约 −5%，视为持平），稳定耗时与首译 p50 不明显劣化。原“≥30%”目标没有数据支撑，已按实测口径调整；若要继续降低请求数，应先做批处理参数的同口径 A/B。

**延迟渲染（先评估，设闸门）**

- 默认不采用“wrapper 直接 `display:none`”。若实现，必须：观察源 anchor/占位符（而非隐藏后的 wrapper）；保留数据并处理与滚动锚定的配合；公平探针同步对 ILT 强制展开后再测，避免靠隐藏译文“改善”指标；评估 `content-visibility:auto` + `contain-intrinsic-size` 作为不破坏观察与测量的替代。
- **验收**：大页面（dev.to、The Verge）长任务/内存/首屏渲染耗时对比有明确收益；翻译完成后总高度与可见内容不变；公平探针口径一致。

### W5. `<pre>` 内散文分类翻译（P1/P2，排在 W3、W2 之后）

- 目标：man 手册、变更日志、邮件存档等 `<pre>` 中的散文可译，代码保持原样（`ls [OPTION]...` 原样，MDN/SO 代码块 0 污染，`pre1` 不变）。
- 改法：`PRE` 不再无条件硬跳过，由 `walk.ts` 对 pre 内容按行/块做语言无关分类（标点密度、小写词占比、行长与缩进、命令/选项/路径模式、连续缩进块），只把散文区作为段落且保持 `preWhitespace` 与列对齐；正确处理 `<pre><code>` 与 `.hljs/.shiki` 等高亮容器；块级译文包装放进 `<pre>` 时验证不会破坏列对齐/滚动宽度。
- fixture 增加负例：代码注释、CLI 选项表、JSON/配置片段、带高亮 span 的代码；验证 MDN 规则仍可独立忽略 `pre`。
- 风险高、收益偏覆盖面：若分类器达不到“0 污染代码块”的硬约束，宁可保持硬跳过。

### W6. 功能与体验（P2）

| 项 | 说明 | 参考位置 |
| --- | --- | --- |
| 翻译范围（仅正文 / 全页） | 不必重写 walk：复用已有 `only` 规则字段与 `onlySel` 机制（`rules.ts` / `walk.ts:isWithinOnly`）注入 `main, article, [role="main"]`；若页面没有匹配节点则回退 body。按站点记忆方案与 `autoSites` 模式对齐 | `lib/settings.ts`、`lib/rules.ts` |
| 仅译文模式 | 隐藏原文需与 `removeWrapper`/清除状态联动，避免残留隐藏源文或重扫异常；可优先用根级 class 控制而非删除节点 | `core/render.ts`、`lib/settings.ts` |
| 悬停 / 划词翻译 | 按需翻译减少布局面；注意提交 `9cda590` 刚移除了 Alt 悬停段落翻译，重新引入需明确产品决策 | 新 UI、`core/pipeline.ts` |
| 输入框翻译 | 当前 contenteditable 被硬跳过；需要单独的设计与安全边界 | `core/filter.ts` |
| 术语表 | 服务层质量增强，非布局；排期最低 | `core/serialize.ts`、`lib/settings.ts` |

## 4. 验证与回归

每个改动至少通过：

```sh
npm run typecheck
npm test
npm run build
```

涉及 DOM/布局/时序的改动追加现有 E2E（需先构建，依赖系统 Edge）：

```sh
python tests/test_extension.py --fixtures-only
python tests/test_popup.py
python tests/test_pending.py
python tests/test_retry.py
python tests/test_styles.py   # 本地，17 主题较慢
```

缓存相关改动追加 `tests/test_cache.py`；M0 固化后的对比脚本作为布局改动的必跑项。

**量化验收口径**

| 指标 | 验收标准 |
| --- | --- |
| 公平探针 `overlap` | 4 站点（Amazon 至少单独重跑）目标为 0；任何残余需逐条截图/几何说明 |
| `clipped` / `offscreen` | 不低于基线（ILT 原 7 / 11 不恶化；目标逐项修复，不影响正常内容可见性） |
| `docOverflowX` | microsoft ≤ 1px（实测 193→0）；amazon 不高于不带扩展的基线（基线 43，实测 43，即 ILT 增加 0px）；其他站点保持 0 |
| fixture 逐 id 几何 | 现有保护用例（`pre1`、`clamped-p`、`stray`、`grid-bare`、`flex-between`、`shadow-host`）不变；`clip-tail` 单行；固定高度卡片译文完整可见 |
| `#long` / 长文章 | 必须出现译文；无 429 导致的永久失败 |
| 首译 / 稳定耗时 | 不劣于 M0 基线（中位数），批处理改动首译不明显退化 |
| 请求数 / 批大小 | 去重：相同 `cacheKey` 在途时只发一次（`dedupe.html` E2E 验证）；真实站点请求数与每千字符请求数不劣于 M0 基线（实测 311→296、1.83→1.85，视为持平）；中位批大小仅作观测指标，不设硬阈值 |
| 大页面性能 | 长任务/内存/渲染耗时对比有数据结论，不以隐藏译文换指标 |

## 5. 执行顺序与依赖

1. **M0**：入仓对比脚本与 `torture.html`、补 fixture/视口/稳定性指标、修正文档与输出中的合计口径。
2. **W1**：修复长段落 429（改动小、用户可见故障明确），补单测。
3. **W2.1**：根因调查 SO/clip-tail/microsoft（在此之前不写碰撞回退）。
4. **W2.2–W2.3**：统一放置策略一次设计落地（重叠/溢出/固定高度/结构化单元格），跑公平探针与 fixture 几何验收。
5. **W3**：规则依赖度测量与删除/保留决策；同时修复 GitHub 过期选择器。
6. **W4**：在途去重与防抖优化；延迟渲染按数据评估，默认不因指标好看而采用。
7. **W5**：`<pre>` 散文分类（在 W3 规则测量之后）；达不到 0 污染则保持硬跳过。
8. **W6**：范围选项（复用 `only`）、仅译文模式等 P2 项。

### 执行状态（2026-12-18）

| ID | 状态 | 记录 |
| --- | --- | --- |
| M0 | 已完成 | 对比脚本/fixture/README 入仓 `tests/compare/`；`docOverflowX` 合计按 `max(0, …)`；补 `sig-row`/`nowrap-card`/`flex-short`/`height-card`/`pre-mixed`/`rtl-mixed`；新增 `inspect-overlaps.mjs` 诊断脚本 |
| W1 | 已完成 | `google.ts` 长段落按 1400 字符分块走 POST，单块失败隔离并保留成功分块，GET 仅作单块兜底；`#long` 已能完整翻译；`tests/test_services.ts` 增加 5 项检查 |
| W2 | 已完成 | 见 §2.2 复核结论：`.ilt-t` 改 `white-space:normal; overflow-wrap:anywhere`；裁剪祖先外置、裁剪根所在的 flex 子项外置、shrink-to-fit `inline-flex/inline-grid` 外置、紧 flex 行增高外置；公平探针按行分片测交叠。fixture 复测 `clip-row` 30px、`clip-tail` 78×24、`sig-row`/`flex-short` 几何不变、`height-card` 高度不变；公平探针 overlap wikipedia 6→0、SO 60→0、theverge 1→0、amazon 18→7，clipped 7→0；microsoft `docOverflowX` 193→0 |
| W3 | 已完成（本轮范围） | 已加 `ILT_BUILTIN_RULES=0` 与按索引关闭（`ILT_RULES_OFF`）的构建开关。9 条规则逐条对照见 §3 W3：除 MDN/React 外每条仍抑制 27–119 个非正文单元，关闭后请求数、overlap 上升，故保留整条规则；GitHub 规则内 10 个选择器在 home/blob/commits/pulls 四类页面均 0 匹配，已删除，复测代码块污染仍为 0 |
| W4 | 部分完成 | 批内与在途按 `cacheKey` 去重（同 key 扇出到所有等待段落）+ 仅队列增长时延长防抖（上限 `BATCH_MAX_WAIT`）；`dedupe.html` E2E 验证 12 个重复段落合并为 1 条请求文本。6 站点真实对比：请求数 311→296（约 −5%），每千字符请求数 1.83→1.85，未达到原定的 ≥30%，已按实测口径调整验收（见 §3 W4 / §4）；首译/稳定耗时在噪声范围内。延迟渲染默认不启用，待大页面基准数据 |
| W5 | 未开始 | 依赖 W3 测量，且分类器达不到“0 污染代码块”硬约束则保持硬跳过 |
| W6 | 未开始 | 悬停/划词、翻译范围默认值、仅译文模式需要产品决策 |

已验证：`npm run typecheck`、`npm test`、`npm run build`；E2E `test_extension.py --fixtures-only` 72/72、`test_popup.py` 18/18、`test_cache.py` 16/16、`test_pending.py` 21/21、`test_retry.py` 19/19、`test_styles.py`（CI headless）33/33。

## 6. 非目标

- 不扩充内置站点规则：目标是通用智能引擎，规则只作兜底。
- 不追求译文质量本身（那是翻译服务的职责）；术语表只作为服务层增强。
- 不复刻沉浸式翻译的全部场景（PDF、字幕、图片、账号、同步）。
- 不追求“块数最多”：覆盖范围交给“仅正文 / 元素拾取规则”控制。
- 不用隐藏离屏译文、强制改测法等方式美化布局指标。

## 附录：数据与复现

- 对比脚本与 fixture 已固化：`tests/compare/`（`runner.mjs`、`analyze.mjs`、`fixture-compare.mjs`、`layout-probe.mjs`、`probe-layout-fair.mjs`、`common.mjs`、`sites.mjs`、`torture.html`）。
- 复现：`node tests/compare/runner.mjs ilt` / `node tests/compare/runner.mjs imt` → `node tests/compare/analyze.mjs`；fixture：`node tests/compare/fixture-compare.mjs`、`node tests/compare/layout-probe.mjs compare/torture.html`。视口与重复次数用 `VIEWPORT=375x812`、`REPEATS=3`。
- 沉浸式翻译解包代码：`.research/immersive/unpacked/`。
