# RigMate DESIGN.md

> **设计契约（单一事实源）**：本文件定义 RigMate 的视觉语言与组件规范。任何 AI 会话或开发者修改 UI 前**必须先读本文件**；新页面/组件与本文冲突时，先改本文再改代码。
> 视觉事实源：`docs/design/reference/plan-workbench.png`（方案工作台）、`docs/design/reference/diy-workbench.png`（高级 DIY）。
> 方法借鉴：[VoltAgent/awesome-design-md](https://github.com/VoltAgent/awesome-design-md)（MIT）；产品决策与红线见 `docs/superpowers/specs/2026-09-28-rigmate-ui-redesign.md`。
> 2026-09-28 定稿：替代旧"技术规格单"视觉体系（boards/ 已删除）。
> 2026-10-23 v2 增补：借鉴 ZCode（zai-org/ZCode）DESIGN.md 的**设计系统架构**——字号刻度、表面分层、输入三态、圆角衰减、图标体系、工具摘要行模式。仅借架构不移植代码；亮色基底与仪器橙不变（与 ADR §3.6"否决整体套用 ZCode"不冲突）。
> 2026-10-23 v3 增补：**自解释化改造**——验收线是"删掉辅助小字后页面功能仍可理解"（见 §1.5 三原则）；信息架构收敛（我的方案页签化、数据运营分组）；全站统一状态词汇（§6.1）。
> 2026-11-21 v4（hallmark full redesign）：**系统重推导 + 主链路四页全深度重构**——按 hallmark redesign 流程（app screen 路径），保留品牌（仪器橙/R 标/红线）与全部内容接线，重推导系统（比率字号刻度/间距比例尺/第二中性色/accent 纪律/密度/签名物），逐屏重组构图。
> 2026-12-16 v5（精密仪器 × 现代 Agent）：**全站视觉重铸，DOM/业务接线不变**——深色石墨导航 + 暖石画布 + 柔阴影浮面；输入改为盒式三态、圆角整体上调、首页居中 hero；资料页统一页头/面板骨架。可被页面实现引用：`src/ui/theme.css` + `globals.css` + `workbench.css` + `session.css` + `v2-workspace.css`。

## 1. Overview

RigMate 是 PC 装机与升级决策的小型专精 Agent。视觉基调：**精密仪器 × 现代 Agent 工作台**——深色石墨导航承载品牌，暖石画布上浮白色柔阴影面板，仪器橙作为唯一主动作色引导用户下一步，绿/琥珀/红只表达真实状态。信息层级永远是：中间当前任务 > 右侧上下文（Agent 进度、需求、诊断）> 左侧导航。

不做：全站深色主题（导航深色是品牌表面，不是全局暗色模式）、渐变、玻璃拟态、卡片套卡片、工具日志墙、Agent 拟人形象、营销 hero。

### 1.5 自解释三原则（v3，验收线：删掉辅助小字，页面功能仍可理解）

1. **控件自解释**：含义靠标签、示例值、结构传达。辅助小字只许两类残留——**诚实红线**（价格口径、ODC-By 数据署名、结论过期警示）与**占位符示例**（输入格式的示例写在 placeholder 里是正当职责）。
2. **结构优先于解释**：空态用结构表达（缺什么补什么，如余量尺图例、空槽提示），不用整段文字讲原理；反馈用就近短句 + 动作按钮。禁止向用户暴露部署/实现细节（dev server、SQLite、commit hash、内部枚举）。
3. **词汇全局唯一**：同一实体全站一套词（§6.1 词汇表），同一动作一个名字（「编辑」永远去 DIY，「继续对话」永远去会话页）；产品页（首页/会话/我的方案/DIY/硬件资料）禁内部术语，数据运营页（证据/审核/诊断）可保留技术语言但不得暴露敏感实现。

### 1.6 噪音预算（v3.1，验收线：页面像正常系统——名词标签、动词按钮、数字，不满屏说明文）
- **标签是名词**（≤4 字优先），不解释用途；用途归 placeholder 示例或 `title` 悬停。违例样例：「预算（元）· 可选，用于余量计」→「预算」。
- **页头只留标题 + 至多一个数据短语**；禁止整句定位说明（"在这里编辑和出报告…"）。
- **每个区块默认 0 条说明段**；说明只允许出现在：空态（一句 + 动作）、诚实红线（价格口径/署名/过期警示）、`title` 悬停、占位符示例。
- 同一信息只说一遍：有 placeholder 示例就不再加尾注，有结构图例就不再写段落。
- 运营页（数据运营分组）允许技术语言，但同样遵守本预算。

## 2. Colors

### Brand & Accent
- **Accent（仪器橙）** `#f4581c`：唯一主动作色。用于主按钮背景、当前导航图标、Agent 时间线节点、重点价格、决策条主按钮。
- **Accent Hover** `#e04a0f`：主按钮悬停/按下加深。
- **Accent Soft** `#fdf0e7`：推荐徽章底、决策条背景、聚焦强调底。

### Surface
表面按层级各司其职，**禁止跨层使用、禁止 ad hoc 透明度叠色**（如 `rgba(ink,0.6)` 这类临时值）：
- **Chrome（石墨导航）** `#20242c`（`--wb-chrome`）：左导航品牌表面；hover `#2b303a`，active `#313743`。
- **Canvas（暖石画布）** `#f5f4f1`（`--wb-canvas`）：页面画布。暖灰，刻意不纯白，让白面板浮起。
- **Surface（面板）** `#ffffff`（`--wb-surface`）：所有内容面板、顶栏、卡片。
- **Surface Subtle / Hover** `#f9f8f6`（`--wb-surface-subtle` = `--wb-hover`）：面板内的摘要底、列表行悬停底。
- **Hairline** `#e8e5e0`（`--wb-hairline`）：面板边框、行分隔线。1px，统一全站。
- **Hairline Strong** `#d9d4cc`（`--wb-hairline-strong`）：输入框边框、可点击分隔。

### 输入三态（盒式，冷静不发光）
- 默认：白底圆角盒 + `hairline-strong` 边框。
- hover：边框加深一档（`#a8adb3`，`--wb-hairline-input-hover`），底色不变。
- focus：边框转仪器橙，底色微升（`#fffdfb`，`--wb-input-focused`），用 3px 柔橙 `accent-soft` 环替代发光大 ring。
- 同一时刻只允许一个焦点强调；焦点样式全站统一，禁止各页面自造。

### Text
- **Ink** `#1b1f24`：标题、正文主色。
- **Ink Muted** `#626a74`：次级说明、表头、时间戳。
- **Ink Faint** `#a3a8af`：占位符、禁用文字。
- 数字、价格、版本、时间戳一律 `tabular-nums` 等宽数字。

### Semantic（只表达真实状态，禁止装饰性使用）
- **Pass 绿** `#16a34a`（底 `#ecfdf3`）：通过、可行、已确认。
- **Warn 琥珀** `#d97706`（底 `#fffaeb`）：待补充、待确认、取舍。
- **Block 红** `#dc2626`（底 `#fef3f2`）：兼容阻断、错误。
- **Info/Neutral** `#6b7280`（底 `#f3f2ef`）：unknown/资料不足。
- 状态呈现统一为 **StatusBadge**：色点/图标 + 状态词，禁止裸色块大面积铺底。

### 结构与资料色（不表达状态语义）
- **石墨结构** `#2b313a`（次级 `#454d58`）：装配轨道节点、预算标尺刻度等重结构元素。
- **铝灰槽位** `#cfd4db`（底 `#eceef1`）：空槽位与槽位边框。
- **蓝灰资料** `#4a5a6c`（底 `#edf1f5`）：资料/参考类说明（如检索来源、证据口径），区别于中性 unknown。
- **轨道线** `#ddd9d3`：装配槽位间连接线；**标尺线** `#cbc6bd`/刻度 `#a3a8af`：预算标尺轨道与刻度。

## 3. Typography

- **字体**：中文系统无衬线栈 `"Segoe UI", "Microsoft YaHei", system-ui, sans-serif`；数字/价格/型号用 `ui-monospace` 等宽 + `tabular-nums`。
- **字号刻度（v4 基线，v5 补 hero，固定刻度，hallmark app-screen 规则）**：接口文字一律用刻度，禁止散装 px 与流式标题；标签/按钮/数据永不用展示字号。

  | Token | 值 | 角色 |
  |---|---|---|
  | `--wb-text-hero` | 34px | 仅首页 hero h1 |
  | `--wb-text-kpi` | 30px | KPI 数字 |
  | `--wb-text-2xl` | 24px | 页面大标题（报告标题、窄屏首页 h1） |
  | `--wb-text-xl` | 20px | 一级阅读标题（方案名） |
  | `--wb-text-lg` | 17px | 区块标题（配置清单、兼容性诊断） |
  | `--wb-text-base` | 14px | 正文、表格、按钮、工作区标题 |
  | `--wb-text-caption` | 13px | 紧凑辅助文案 |
  | `--wb-text-sm` | 12px | 次要说明、表头、时间戳、摘要行 |
  | `--wb-text-xs` | 11px | 徽章、计数器、最弱元数据 |

  - 层级靠**字重**分级（700/600/500/400）；刻度外的字号一律违例（不再设白名单）。
- 中文正文行高 1.6；表格单元格内不换行截断时用 ellipsis + title。

## 4. Layout

### 三栏工作台（≥1200px）
- **左导航 232px**：深色石墨 `--wb-chrome` 品牌表面；Logo + 副标题置顶；导航项 40px 高、44px 命中目标；active = `chrome-active` 底 + 橙图标 + 左缘短竖线。
- **签名物（每屏一个被记住的对象）**：首页=composer；方案会话=事件时间线+方案卡；我的方案=台账表；高级 DIY=清单+兼容诊断。构图围绕签名物组织，其余让位。
- **主区自适应**：页面内容面板化，面板间距 16-18px；面板内边距 18-24px。
- **右上下文栏 340px**：顶部为语义标题「核验台」；内容按 四阶段轨道 + VerificationDesk（核验台）→ 处理记录（折叠）→ 需求摘要 排列；DIY 页下半为诊断，方案页下半为需求摘要 + 待确认。DOM 顺序主内容先于上下文栏，读屏与窄屏单列时主任务优先。

### 顶部工作栏
方案标题 + 状态徽章在左；预算摘要居中；全局主动作插槽在右。**顶栏只允许一个橙色主按钮。** 自然语言修订输入不属于顶栏，由方案页内容区（配置清单或决策条之后）承载；历史版本提示保留在顶栏。

### 断点
- `≥1200px`：三栏。
- `900-1199px`：右栏并入主区底部（两栏）。
- `<900px`：左栏折叠为顶部横向菜单（可换行平铺，禁止文字竖排）；右栏内容按"主任务 → 上下文"顺序单列排列。所有主要按钮保持可达，**全站禁止横向滚动**。

## 5. Shapes & Elevation

- **圆角按嵌套深度衰减（v5 上调）**：第一层可见圆角容器 14px（面板 `--wb-radius-panel`）→ 内嵌控件 10px（`--wb-radius-control`）→ 再嵌套一层（菜单项、内层 chip）8px（`--wb-radius-nested`）→ 胶囊/圆点 999px。16px 以上圆角**白名单制**：仅首页 composer 外壳可用；"到处大圆角"是违例。
- **阴影（v5 柔化分层）**：浮面 `--wb-shadow-panel`（2 层轻柔阴影）；重点浮起用 `--wb-shadow-raised`；浮层/吸底输入框用 `--wb-shadow-overlay`。**背景分层比阴影强度更重要**——层级优先用 canvas/surface/subtle 三层底色表达。
- **发丝线优先**：结构关系用 1px `#e8e5e0` 表达，阴影只给"浮在画布上"的面板。

## 6. Components

### 图标体系（v2，lucide-react）
- 图标一律用 `lucide-react` 组件，尺寸基线 **16px**（紧凑场合 14px，图标按钮 18px 封顶），`strokeWidth` 默认 2、次级场景可 1.75。
- **禁止用 unicode 字符当图标**（`→ ↻ ⚠ ✓ ✕ › ▸` 这类文本符号）：跨平台字形不一、有 emoji 化风险、无法继承语义色。装饰用图标必须 `aria-hidden`；承载语义的图标必须配可访问文本。
- 图标颜色只许用语义 token（`--wb-ink-muted` / `--wb-accent` / 语义色），禁止硬编码 hex。
- 常用映射：提交/前进 `ArrowRight`、次级前进 `ChevronRight`、展开 `ChevronDown`、通过 `Check`、阻断/警示 `AlertTriangle`、关闭/清除 `X`、重试 `RefreshCw`、检索 `Search`。

### BrandSidebar（左导航）
Logo（30px 橙底圆角方块 + 白 "R"，与 icon.svg 同源）+ "RigMate" + 副标题"PC 装机决策工作台"（与 metadata 品牌名一致）。导航图标用 lucide（16px，strokeWidth 1.75）。深色石墨表面（`--wb-chrome`），文字用 `--wb-chrome-text` 系列。导航为**主入口 + 数据运营分组**结构（v3）：
- 主导航（aria-label="主导航"）：**开始配置、我的方案、硬件资料、高级 DIY**（`/`、`/projects`、`/hardware`、`/diy`）。归属规则：`/design` 与 `/design/[id]` 归属"我的方案"active（AI 会话是其页签）；`/builds/*`（报告）归属"高级 DIY"active。
- 数据运营分组（aria-label="数据运营"，分隔线 + caption）：**证据台账、审核台、运行诊断**（`/evidence`、`/review`、`/diagnostics`）——面向自己的数据工具，与消费者功能隔离；审核台必须有直达入口。
任何已有路径均可到达。当前项：`chrome-active` 底 + 橙图标 + 左缘 3px 短竖线；非当前项浅灰字，悬停提亮。禁止用 CSS 隐藏重复链接；导航 aria-label 与链接名称唯一。

### 6.1 统一状态词汇表（v3，实现：`src/ui/status-vocabulary.ts`）
方案会话（design request）四态，全站唯一：**生成中 / 待补充 / 待确认 / 已接受**（acceptedBuildId 非空时强制"已接受"）。禁止同义改写（历史违例：「待补充目标」「已生成正式方案」）。
动作命名：去 DIY 编辑 = 「编辑」；进会话继续 = 「继续对话」；出检查报告 = 「报告」。加载失败反馈统一 LoadError 组件（短句 + 重试），禁"请确认开发服务器正在运行"。

### AssemblyRail（装配轨道）
八类硬件（处理器/主板/显卡/内存/存储/电源/散热器/机箱）各占一个槽位，桌面横向排列，窄屏在组件内部横向滚动（**不得让页面 body 横向滚动**）。每个槽位必有：可访问名称（类别 + 状态）、类别文字、状态文字、详情入口。状态集：empty（等待目标）/ retrieving（检索中）/ ready（已就绪）/ attention（待确认）/ conflict（有冲突）/ unknown（资料不足），状态同时用图形、文字和颜色表达，不依赖单一通道。空槽位语义是"等待目标/待补充"，**不填虚构硬件型号或价格**。槽位可选回调 `onSelect(category)`。

### BudgetRuler（预算标尺）
只消费 `BudgetRulerView`：显示预算范围线、估算区间、当前中值与状态文字（unknown/within/crossing/over）。无预算显示"未设置预算"，**不把 0 当成预算**。标尺必须有文本替代（aria-label + 可见区间数字），不能只依赖颜色或位置表达超支。

### VerificationDesk（核验台）
右栏顶部的核验结论列表：按 **conflict → attention → unknown → pass** 固定排序；每条显示影响、证据入口（`evidenceLabel`，无则不渲染）和动作按钮（`actionLabel`，无则不渲染空按钮）。Agent 事件不在组件内部生成，只能作为折叠的"处理记录"插槽传入。搭配四阶段轨道（理解目标 → 检索目录 → 搭配方案 → 核验清单）呈现方案生成进度，阶段状态来自真实 `AgentEvent`。

### WorkspaceHeader（顶栏）
见 §4。修订输入在方案页内容区，提交走 `POST /api/design/[id]/revisions`。

### AgentProgressCard（Agent 处理进度）
垂直时间线：完成=橙色实心圆+对勾、进行中=橙色描边空心、等待=灰描边。每步：标题 + 1-2 行说明 + HH:mm 时间戳。数据来自 `AgentEvent`，**不伪造分步动画**；同步生成只显示"已完成"态。

### 会话工具摘要行（session tool row，v2 借鉴 ZCode ToolSummaryRow）
时间线里的工具调用**不做成卡片**，做成一行可展开摘要行：`状态点 + 类别词 + 摘要（--wb-text-sm，最弱墨色 ink-faint）+ 旋转 chevron`，整行点击 `<details>` 展开。摘要文字刻意弱化，避免过程噪音喧宾夺主。运行中：类别词用**文字扫光**（背景位移的柔和高光）表达，不用旋转 spinner；失败：状态词挂虚线下划线，`title` 提示失败原因。状态点保持形状+文字+颜色三通道（点形=就绪/菱形=待确认/空心=检索中），不依赖单一通道。

### BuildPartsTable（配置清单表）
固定列：部件（图标+类别）、型号、数量、参考价格、详情箭头。行高 44px、发丝线分行、悬停 `--wb-surface-subtle`。价格右对齐等宽。底部合计行加粗。

### DecisionBanner（决策条）
浅橙底横条：左侧 💡 图标 + "现在需要你决定" + 取舍说明；右侧最多两个动作按钮（橙主 + 白描边次）。数据来自 `decisionItems`。

### StatusBadge（状态徽章）
`色点 + 状态词`，语义色 §2。状态全集：loading / ready / attention / conflict / unknown / accepted / error。

### CompatibilityPanel（兼容性诊断，DIY 右栏）
按 **阻断 → 待补充 → 通过** 固定排序的卡片列表：状态徽章 + 结论标题 + 依据（折叠）+ 建议（橙色箭头引导动作）。通过项在存在问题时折叠为一行；全通过时照常展开。

### 按钮
- **Primary**：橙底白字，10px 圆角，13px/600，padding 8px 16px；hover `#e04a0f`，柔橙阴影 `0 2px 6px rgba(244,88,28,.25)`。
- **Secondary**：白底灰边（hairline-strong）Ink 字；hover 边框转橙。
- **Ghost/Text**：无边框，用于行内操作（改/删仍需就近确认）。
- 同屏主按钮唯一；破坏性动作红色文字 + 两步确认。

### 表单输入
白底、`hairline-strong` 边框、8px 圆角、focus 时橙色 2px outline（offset 0）。标签 12px/600 在输入上方。错误信息紧贴输入下方红色 12px，**不丢用户已输入内容**。

## 7. States

| 状态 | 呈现 |
|---|---|
| loading | 骨架屏或 quiet 步进指示（`.agent-step`），不伪造进度 |
| ready | 正常内容 + 主按钮"接受这一版" |
| attention（待确认） | DecisionBanner 优先于主按钮 |
| conflict（阻断） | 红 StatusBadge + 可执行建议；"接受"禁用，"进入 DIY 修正"可用 |
| unknown（资料不足） | 中性徽章 + 需要补充的具体字段 |
| error | error.tsx 模式：重试 + 回首页，不丢输入 |
| 空态 | 一行安静说明 + 一个入口按钮，不做图标虚线框 |

诚实红线：价格一律标注"经验估算/证据日期"；无依据字段显示"待补充"而不是猜值；规则式生成如实标注，不冒充 AI 智能搭配；演示数据不得接入正式接受/导出链路。

## 8. Motion

- 时长两档：**150ms**（hover/按下/颜色）与 **250ms**（面板展开、时间线节点点亮）。
- 步进指示呼吸动画 1.2s 交错；仅用于进行中状态。
- **动效克制（v3.2）**：只允许状态类动效（运行中圆点呼吸、hover 底色过渡）；禁止装饰性动效——文字扫光、悬停位移、发光阴影、首字母变色这类"花活"一律不做，正经系统靠信息层级而非动效表达。
- 全部动效尊重 `prefers-reduced-motion`（直接呈现终态）。

## 8.5 外部设计审计（v3.2，基准：Together AI hallmark 的 Floor/Reflex 门）

RigMate 不是 hallmark 构建，但其 sloplint 门作为**外部 AI-slope 审计标准**吸收：

**已对齐的硬规则（永久生效）**：全 token 化（颜色/字体字面量不得出 token 块，`--wb-ink-inverse`/`--font-ui`/`--font-mono` 已建）；禁 `transition: all`（列明属性；width 过渡改 transform scaleX）；`html, body { overflow-x: clip }`；粘连箭头（"查看商品页 ↗"类）禁止——箭头用 lucide 组件或删除；范围符用 `～` 不用 en dash；计数并列用发丝线或顿号分隔，不用中点串；disabled 必须 `cursor: not-allowed` 三通道。

**记录在案的豁免（逐条理由）**：
- 首页橙色 "R" 与方案卡「推荐」徽章：是 wordmark / 状态芯片，不是 announce 型 eyebrow（hallmark 自己的豁免条款）；
- 三栏 sticky：brand-sidebar / workbench-header / workbench-aside 分属不同 grid 列，滚动时互不重叠；
- Hallmark 印章：本仓库非 hallmark 构建，CSS 头注释是自有出处体系；
- REFLEX 24b 间距刻度（约 260 处 3/5/7px）：本系统用「语义间距」而非严格 4px 倍数，属已知取舍；
- WARN 40 状态色浅底对比度（3.0–3.3:1）：语义色 token 是契约色板，调整留对比度专项。

**运行方式**：`node ~/.agents/skills/hallmark/scripts/sloplint.mjs src --scope app --genre modern-minimal`（skill 已装本地）。

## 9. Voice（文案语气）

- 用户视角短句："现在需要你决定"、"已完成候选检索"；禁止开发者口吻（"规则引擎在线"、"模块接线"）。
- 每条状态给下一步动作；每条问题给依据入口（"查看依据"折叠）。
- 数字诚实：估算标估算，未知标待补充，失败标失败原因。
