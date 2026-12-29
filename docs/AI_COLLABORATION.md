# RigMate AI 协同开发报告

> **总计划入口：** 开始任何跨模块工作前，先阅读 [PROJECT_MASTER_PLAN.md](./PROJECT_MASTER_PLAN.md)。它定义项目长期目标、分层边界、数据契约、里程碑和维护规则；本文件记录动态进度和窗口交接信息。

> **本文档的用途**：AI 协同开发的"进度锚点"。每完成一个大的功能板块，AI 必须更新本文档（进度快照、里程碑、下一步），然后 git 提交推送——这是与用户约定的固定动作。
> **任何新会话 / 协作者，开工前先完整读完本文档，再按需读第 2 节的文档，不要凭猜测继续开发。**
>
> 最后更新：2026-10-16 ｜ 当前阶段：**内部 Alpha 自测模式运行中（2026-10-16 定位收口：仅本机 localhost:3000，容器 rigmate-alpha 挂宿主真实数据卷 + GLM key，开机自启）**——工程侧 Phase 2（M1-M6）+ Phase 5 首块 + Alpha 准备（v4.27-v4.35）完成。**自测速查与停止/更新命令见 docs/DEPLOYMENT.md §6**；反馈驱动修复，后续如需外部用户再放行 TCP 3000。
> **换窗口交接：先读 §0 交接快照。**
> 仓库：<https://github.com/XyYpower/RigMate>（main 分支）｜ 本地：`D:\XyyWork\RigMate`

---

## 0. 交接快照（2026-09-24 M33 产品化收口后状态，新窗口先读这节）

- **Git**：M27-M33 已提交至 `1112bf8`；本节所述 V2 规划为后续文档变更，远程状态以 `git status -sb` 和推送结果为准。
- **测试基线（2026-10-08 UI 重置后）**：247 单测 + 53 E2E；lint / typecheck / build 全过。**E2E 静默纪律再次应验**：3000 端口 dev server 开着跑 E2E 会引发 ERR_CONNECTION_REFUSED 雪崩，先杀再跑（本次 UI 重置窗口 E2E 与 3000 端口 dev server 共存时未复现雪崩，但纪律不变：跑全量前先清场）。
- **本机注意事项**：
  - **dev 环境必须放行 127.0.0.1**（2026-09-29 实证）：Next 16 默认把 127.0.0.1 视为跨域并阻断 dev 资源，症状是页面"能打开但没数据"（服务端渲染壳正常、React 不水合）。`next.config.ts` 已配 `allowedDevOrigins: ["127.0.0.1","localhost"]`，不要删；若页面疑似"没数据"，先在浏览器控制台看有无 `Blocked cross-origin request`。
  - E2E 需 `RIGMATE_E2E_EXECUTABLE_PATH`（见 §6）；**E2E 必须在"静默机器"上跑**——若同机还有 dev server/构建在跑，会出现 5 倍耗时与超时雪崩（2026-09-22 实证，两个假失败由此而来，清场重跑即绿）；
  - E2E webServer 是 `next dev`（3100 端口，`reuseExistingServer: true`），**新路由首次访问有编译延迟**，断言默认 5s 超时；
  - 开发库现存用户真实项目 2 个（9ca80d6e=98x3D/微型X874 两件；51345d25=用户 09-22 自建测试项目三件）——**都不要删**；
  - dev server（3000 端口）可能由本窗口遗留进程跑着，接手先查端口；
  - **改 migrate.ts 后必须重启 dev server**（迁移每进程只跑一次；v6 已含 design 五表）；
  - **Bash 工作目录会漂移**：命令一律先 `cd /d/XyyWork/RigMate`；
  - GitHub 推送偶发闪断，重试即可。
- **功能现状**：V1-A 全部（M1-M26，见 §3/§4）+ **M27 产品方向重校准**（业务规格 V2 / 系统布局 v2 / 视觉母版方案工作台版）+ **M28 目标驱动垂直切片**：`/` 自然语言目标入口（FormData 原生提交，预算可从描述识别"2 万/2w/8000"）→ POST /api/design → `src/domain/design/`（意图解析 intent.ts + 预算分档候选 proposal.ts，纯函数）→ `design_requests/design_proposals/proposal_items/agent_runs/agent_events` 五表（v6 迁移）→ `/design/[id]` 审阅页（方案主视觉 + Agent 活动流 + 依据折叠 + 兼容冲突禁接受）→ POST /api/design/[id]/accept（幂等，复用 createBuild/addBuildItem/checkBuild，自动跑检查）→ `/diy?project=` 高级 DIY。旧 869 行工作台整体迁至 `/diy/page.tsx`，功能契约与 E2E 全部保留。
- **产品方向（M27）**：普通用户从自然语言目标开始，Agent 生成可编辑方案并自动校验；经验用户在同一方案中进入 `/diy` 高级工作台。旧的"副驾最后接入"与"选件→手动检查→导出"不再是 V2 主流程。
- **诚实边界（重要）**：当前方案生成 = **本地目录规则式分档选择**（预算 <1.4万 → 9600X/4060/650W；1.4-2.3万 → 9800X3D/4070S/850W；≥2.3万 → 4090 档），价格区间为按型号的经验估算（界面标注"经验估算，非实时成交价"），**尚未接入 LLM/RAG**。Agent 活动流文案如实写"本地目录就绪…按预算档位挑选候选"。禁止把规则式生成说成"AI 智能搭配"。
- **设计单一事实源**：`docs/design/10-系统布局规划.md` v2；视觉层 `docs/design/README.md` 与 `00-visual-system.md`。
- **可信边界**：现有 `Build`/`BuildItem` 继续表示用户接受后的正式方案；Agent 生成中的候选存为 DesignProposal；兼容冲突的草稿服务端拒绝直接接受（409），"自己调整配置"以 allowConflicts 显式进入 DIY 但检查结果照实保留冲突。
- **数据现状（M29 后 / v4.7 扩展）**：自有规格库 `canonical_products` 表为运行时首选——`npm run catalog:db` 一键把 种子 34 + 人工 49 + BuildCores 26,121 清洗入库（幂等，同 id 先到先得）；库为空时自动回退 JSON 三层合并（历史行为）。ZOL 补缺走 `npm run catalog:db -- --update <file>`（只填缺失字段、不覆盖已核值、不允许静默创建新品）。**v8-v10 质量系统**：`product_sources` / `product_field_evidence` / `data_quality_events` / `pending_catalog_queue` 四表 + canonical_products 身份五元组、quality_status、merged_into 列（存量行默认 partial）；字段质量判定纯函数在 `src/domain/catalog/quality.ts`；人工审核服务 `src/application/catalog-review/service.ts`（API：POST /api/catalog/review 七 action + /api/catalog/queue），所有写操作强制 reviewer 署名；BuildCores 再导入走 `npm run catalog:db -- --merge-buildcores`；质量报表 `npm run catalog:quality` + /hardware 只读面板。**价格隔离（v10）**：price_evidence 增 canonical_product_id / region / review_status（unreviewed→verified/rejected，rejected 终态），PATCH /api/evidence 审核流转，价格绝不写规格质量状态。**发布门禁**：`npm run gate:data` = typecheck+lint+test+数据门禁脚本（G1 schema 版本 / G2 无来源 verified / G3 verified 必填齐全 / G4 降级留痕 / G5 批次报告 / G6 价格绑定悬空）。字段纪律 = 只存决策字段 + 可选 refUrl；商品页链接缺失时前端拼京东搜索链接兜底（只链不爬）。规格查证走审核链路（查证 → addReviewSource/addReviewEvidence → verifyReviewEvidence → publishProduct）。
- **架构决策（2026-09-23）**：评估并否决"整体套用 zai-org/ZCode 开源工作台改造 UI"——产品对象不匹配/集成重量失控/深色 IDE 风是已否决路线（ADR §3.6）；允许逐件拆用 Vercel `ai-elements`（Apache-2.0，npm 独立包）做 M30+ 副驾组件。
- **样本进度**：11/20 份（samples/，配比 整机10+自购10——**缺自购单**，用户收集中）。
- **下一项工作（新窗口执行）**：~~先对 `feat/decision-bench-ui` 做合并决策~~ **已完成（2026-10-14）：`feat/decision-bench-ui` 已 fast-forward 合并回 `main` 并推送（main 无分叉、零冲突，54 个提交一次到位）；日常开发继续在该分支**。当前主线工作 = launch-readiness Phase 2（M1 会话契约已落地 v4.28，下一块 M2 规范化召回）；历史遗留的证据池收口计划已被 v4.19-v4.27 的内核恢复/建议层工作覆盖，不再单独执行。
- **UI 重置窗口交接（2026-10-08）**：新组件在 `src/ui/workbench/{assembly-rail,budget-ruler,verification-desk}.tsx`，纯展示、只吃视图类型；映射纯函数同文件导出并被 `tests/ui/workbench-views.test.ts` 覆盖（14 例）。导航两栏结构（主导航 aria-label="主导航"、场景入口 aria-label="场景入口"），`/design/[id]` 归属"我的方案" active。方案页修订输入已移至内容区（`.revision-inline`），顶栏只有 `summary`（预算摘要）插槽；E2E 断言锚点：核验台 heading、`.budget-ruler`、`.build-parts-verify`、`.verification-log`。冲突态 UI（接受禁用 + 核验台冲突条目）因生成器恒兼容无法经 API 黑盒到达，由单测 + DIY 冲突 E2E 覆盖，详见验收文档已知限制。
- **收口轮交接（2026-10-08，`fix: close decision bench layout gaps`）**：① `AssemblyRail` 新增 `layout="track" | "grid"`（方案页主区用 grid=4×2，<720px 2×4；首页仍 track + `.home-rail-hint` 滚动提示）；② 核验台双挂载：`.design-desk-aside`（≥1200px）/`.design-desk-inline`（<1200px，配置清单后、决策前），组件已去 `id` 改 `aria-label`——**给核验台写测试必须 `filter({ visible: true })`**，否则 strict mode 撞双份 DOM；③ `/projects`、报告页已统一 WorkspaceHeader + 状态徽章，报告页打印 CSS 隐藏 `.brand-sidebar/.workbench-header/.workbench-aside`（顺带修了侧栏被打印的旧问题）；④ 页头 meta 长句在 <900px 允许换行（曾致 390px 溢出，勿回退 nowrap）。
- **本轮用户确认的方向**：首批服务新手；Agent 调大模型协助生成配置，但候选、规格、价格和兼容结论必须有系统数据与规则支撑；可整体重构前端，要求简洁、清楚、舒服；参考开源 Agent 工作台的信息层级与任务状态，不整体移植代码或通用聊天壳。首轮交付可运行前端原型，桌面优先、手机适配。
- **前端所有权**：归 AI 窗口（全栈）。

## 0.5 并行工作线登记（多 AI 协作时必读）

> 本节用于**多个 AI 同时开发时互相定位**，避免改到对方的文件。
> 每条工作线有独立文档，可以独立更新，互不覆盖。

| 工作线 | 独立文档 | 主要改动路径 | 状态（2026-12-19） |
|---|---|---|---|
| **A：Agent UI / 选件闭环** | 见 §0 交接快照 + 版本记录 v4.43 | `src/application/agent/`、`src/application/design/`、`src/domain/design/`、`src/domain/catalog/ranking.ts`（预算档位项 + 点名匹配的 exact/alias 分桶）、`src/domain/catalog/normalize.ts`、`src/contracts/agent-events.ts`、`src/ui/session/`、`src/app/globals.css`、`src/app/page.tsx` | **上线闭环（2026-12-17 → 12-19，v4.43）**：预算档位门 + 约束感知选件 + 确定性自动换件 + 助手叙述（`message` 事件）+ 会话页对话式重排 + 单一类别词典 + 首页修正 + 点名型号修复（变体不混淆、没有可用条目如实说明）。余项见 v4.43「没做 / 待办」。 |
| **A-UI：UI 产品化 v5（精密仪器 × 现代 Agent）** | 根目录 `DESIGN.md`（**v5**，2026-12-16 起） | `DESIGN.md`、`src/ui/theme.css`、`src/app/globals.css`、`src/ui/workbench/**`、`src/ui/v2-workspace.css`、`src/app/page.tsx`、`src/app/layout.tsx`、`src/app/diy/**`、`src/app/projects/**`、`src/ui/session/**`、`src/app/evidence/page.tsx`、`src/app/review/page.tsx`、`src/app/hardware/page.tsx`、`src/app/builds/[id]/report/page.tsx`、`vitest.config.mts` | **v5 全站视觉重铸完成（2026-12-16）**：深石墨导航 + 暖石画布 + 柔阴影浮面；盒式输入/大圆角/柔阴影；首页居中 hero + 最近方案通栏；会话时间线降噪；DIY 三栏面板化；资料/运营页统一 WorkspaceHeader；硬件资料切换类别即显真实条目；报告整合为完整文档卡；修“我的方案”表重复时间列。DOM/E2E 锚点保持。验证：lint/typecheck + 557 单测 + build + 数据门禁 6 项 + E2E 59/59 通过；三档宽度无横向溢出。遗留：单测在 Git Bash 下 Vitest 5 runner 失败，Windows PowerShell 正常；沿用 v3 自解释/状态词/诚实红线。 |
| **B：中文展示层 + 大陆目录采集** | [CN_CATALOG_AND_LOCALIZATION.md](./CN_CATALOG_AND_LOCALIZATION.md) | `src/domain/catalog/localization.ts`、`src/infra/catalog-import/cn/**`、`src/infra/catalog-import/display-names.ts`、`scripts/collect-cn-catalog.mts`、`scripts/repair-cn-names.ts`、`scripts/localization-report.ts`、`scripts/catalog-duplicate-report.ts`、`tests/catalog/**` | 已完成管道，见 B 文档 §4 结论 |
| **C：数据溯源 + 平台世代表**（2026-12-17 起，用户授权全权接手数据层） | [DATA_OPERATIONS_PLAYBOOK.md](./DATA_OPERATIONS_PLAYBOOK.md) §14–§16 | `src/domain/catalog/generations.ts`、`src/domain/catalog/ranking.ts`（世代项；预算档位项与点名匹配的 exact/alias 分桶归 A 线，改前互相知会——A 线 2026-12-19 改了点名匹配、未动世代项；配套的 `normalize.ts` 别名守卫也是 A 线的）、`src/infra/catalog-import/hwagent/**`、`src/infra/catalog-import/cn/**`（B 线已完结，接管）、`data/catalog/hwagent-review.json`、`scripts/import-hwagent.ts`、`scripts/crosscheck-hwagent.ts`、`scripts/verify-msi-official.ts`、`scripts/data-release-gate.ts` | 2026-12-17：spec 补 `chipset` / `gpuChip`；hw-agent 复核裁定（隔离 2 条、更正 45 处）+ BuildCores 比对脚本 + 门禁 G7；世代表 46 行接入排序与默认池策略 + 门禁 G8。2026-12-18：msi.cn 新模板解析器 `cn/msi-nuxt.ts` + `catalog:verify-msi`；微星 52 块主板对官网，41 处错值按官网更正（裁定新增 `override` 类型），294 条 S1 证据入库。待办：其它品牌（华硕 / 技嘉 / 华擎）照同一套路补一手证据、微星 294 条证据待人工盖章转 `verified`、Intel 12/13 代 PPT 之外的 CPU 字段复核、选件理由世代守卫接线（`sanitizeGenerationClaim` 已是纯函数，等 A 线 `intent-llm.ts` 改动落地后接）。 |

**分工边界（避免冲突）**

- A 线**不要改**：`src/domain/catalog/localization.ts`、`src/infra/catalog-import/cn/**`、
  `scripts/collect-cn-catalog.mts`、`scripts/repair-cn-names.ts`、`tests/catalog/**`
- **A 线对 C 线的知会（2026-12-19，v4.43）**：`src/application/design/intent-llm.ts` 与提示词注册表的改动已随 `fd19807` 落地（`selection-v2` + 守卫 `tierCap`），HEAD 上全部门禁通过，`sanitizeGenerationClaim` 可以接线；接线时请改前知会。A 线在 `ranking.ts` 里只动了点名匹配（exact / alias 分桶）并配套改了 `normalize.ts` 的别名守卫，**没有动世代项**；离线召回收口为 Recall@6 96.2% / 空结果准确率 100%，接线后请保持这两项不回退。
- B 线**已避开**：`src/app/globals.css`、`src/app/page.tsx`、`src/ui/session/**`、
  `src/application/agent/**`（B 线只在 `src/ui/session/proposal-card.tsx` 与
  `src/ui/workbench/build-parts-table.tsx` 改了**取名渲染**，不碰会话与 Agent 逻辑）
- 双方都会碰到的共享契约（改动前先各自确认）：
  `src/contracts/design.ts`、`src/domain/build/types.ts`、`src/domain/catalog/search.ts`、
  `src/infra/db/migrate.ts`、`package.json`

**B 线对全局的三处变更（需要 A 线知悉）**

1. **`canonical_products` 新增 `name_zh` 列（schema v13）**：只读展示层字段，
   不参与规格质量判定；`LATEST_SCHEMA_VERSION` 已 12 → 13
2. **`proposalItemSchema` 新增 `displayName` / `displayNameOriginal`**：由
   `design-repository.mapProposal` 在读出时附加，**不落库**；旧数据自动获得中文名
3. **`Build` 响应的 `items` 附带展示字段**：`withBudgetSummary`（builds/service.ts 的唯一出口）
   统一附加，同样不落库

**B 线留下的已知缺口（别重复踩）**

- `price_evidence` 仅 6 行、**verified 0 行** → 预算排序无法激活，这是产品"看起来没效果"的根因
- 大陆厂商官网**不公开售价**，官网采集解决不了价格缺口
- msi.cn **AM5 新型号（X870E/B850/Z890）是 404**，不存在可逆向的接口

---

## 1. 一分钟了解项目

- **产品定位**：面向 PC 装机与升级决策的 Agent 工作台——用户说目标（如"2 万预算白色海景房剪辑+游戏"），系统生成可编辑方案并自动校验；经验用户走 `/diy` 逐项精调。
- **核心理念**：目标驱动 + 确定性规则 + 可追溯证据；缺数据时诚实输出"待补充/未知"，**绝不猜默认值**；价格按证据或经验估算分别标记，当前选件如实写"规则式生成"。
- **明确不做**（红线，见业务规格 V2 §12）：全网实时比价、电商爬虫、自动下单、价格预测、多 Agent 宣传、未经授权的数据集、把模型经验冒充精确事实。
- **技术形态**：Next.js 16 + React 19 + TypeScript 模块化单体；SQLite（WAL 模式）+ Drizzle ORM；Vitest + Playwright。
- **当前状态**：V2 目标驱动主链路本地可用；可插拔 LLM 可理解目标和修订意图，选件仍是规则式预算分档。尚未部署公网，也未让模型在受约束的目录候选中生成组合。

## 2. 必读文档（按顺序）

| 顺序 | 文档 | 作用 |
|---|---|---|
| 1 | `docs/PC_DIY_装机助手_业务逻辑规格_v1.md` | 业务单一事实来源：范围、规则定义、数据模型、验收标准。**需求变更先改这里再改代码** |
| 2 | `docs/PC_DIY_装机助手_技术架构决策_v1.md` | 技术选型 ADR：为什么是 Next.js/SQLite/自研规则引擎，为什么不用那些 |
| 3 | `docs/PC_DIY_装机助手_前端UI设计_v1.md` | 前端 UI 设计参考（用户添加） |
| 4 | [CN_CATALOG_AND_LOCALIZATION.md](./CN_CATALOG_AND_LOCALIZATION.md) | **中文展示层 + 大陆目录采集**工作线（并行开发登记见 §0.5）。改目录、规格字段、产品名显示前必读 |
| 5 | 本文档 | 当前进度、已知问题、协同约定 |

## 3. 进度快照（V1-A 清单）

| 事项 | 状态 |
|---|---|
| 工程骨架 + 质量门禁（lint / typecheck / vitest / build / e2e） | ✅ 完成 |
| SQLite 持久化（仓储层 + 懒初始化单例 + 自动建表迁移） | ✅ 完成 |
| 八类配件录入（CPU/主板/显卡/内存/存储/电源/散热器/机箱，spec JSON + Zod 分类校验） | ✅ 完成 |
| 12 条确定性兼容性规则 + 阻断→待补充→警告→通过优先级报告 | ✅ 完成 |
| 检查结果落库 + 刷新后恢复 + 过期标记（清单指纹对比） | ✅ 完成 |
| 历史项目切换 / 删除（两步确认）/ 表单草稿按类别隔离 | ✅ 完成 |
| UI F1 铺底：语义状态 tokens + 六要素诊断卡组件 | ✅ 完成 |
| 前端版式 v3：技术规格单（去卡片化 / 等宽数据 / 报告式诊断条款） | ✅ 完成（M16） |
| 预算字段与价格手动录入 | ✅ 完成（M10 后端契约 + M13 预算余量计与价格/预算录入） |
| 标准型号目录（种子数据 + 点选自动带出规格 + 来源标记） | ✅ 完成（M17）；候选模糊匹配与目录运营为后续增强 |
| 配件条目编辑 / 删除（PATCH/DELETE + 编辑态表单 + 两步确认） | ✅ 完成（M14） |
| 数据库迁移版本检测（schema_version + 版本化迁移 + 启动日志 + 降级拒绝） | ✅ 完成（M18） |
| 目录批量录入工具（CSV 模板 + 导入命令 + 审计，M20 方案 A） | ✅ 完成（M20，预填 49 条已入库） |
| UI 系统化：视觉母版（12 SVG 画板 + 生成脚本） | ✅ 完成（M21，docs/design/） |
| UI 系统化：导航壳 + 硬件中心 + 占位页 + 目录总览 API | ✅ 完成（M22，系统布局第一步） |
| UI 系统化：方案库 /projects（项目列表 + ?project 直达 + 复核入口） | ✅ 完成（M23，系统布局第三步） |
| 报告导出 /builds/[id]/report（图框标题栏 + 按状态分组条款 + 打印/PDF） | ✅ 完成（M24，系统布局第四步·三步流闭环） |
| 整机复核：粘贴配置单 → 解析 → 候选确认 → 一键建项目检查 | ✅ 完成（M25，方案库内） |
| 证据台账 /evidence（price_evidence 追加式快照 + 手动录入 + 过滤） | ✅ 完成（M26，v5 迁移） |
| 产品方向重校准：业务规格 V2 + 系统布局 v2 + 视觉母版方案工作台版 | ✅ 完成（M27，只改文档） |
| 目标驱动垂直切片：/ 目标入口 + /design/[id] 审阅 + 接受进 DIY（v6 迁移五表） | ✅ 完成（M28，规则式生成） |
| BuildCores 目录导入器（离线导入 + commit 固定 + ODC-By 署名 + 审计表） | ✅ 完成（M19，已导入 26,121 条） |
| 业务验证：20 份真实清单样本（已 11 份，目标配比 整机10+自购10）+ 5-10 名用户访谈 | 🔶 进行中（用户收集） |
| V1-B：替代方案 / 估值曲线（价格证据链已由 M26 台账承担录入侧） | ⬜ |
| M30：可插拔 LLM 意图解析（结构化输出 + 降级；非完整 RAG/模型选件） | ✅ 完成 |
| M31：自然语言修订方案 / M32：版本差异与 DIY 渐进披露 / M33：产品化收口 | ✅ 完成 |
| M34：新手工作台体验基线（入口 / 方案 / 修订 / 硬件查询） | ✅ 完成（真实 API + 仪器白视觉层 + 21 E2E） |
| M35：历史版本只读切换 + 逐件依据展开 + 真实版本回传 | ✅ 完成（22 E2E；旧版禁止接受/修订，最新版本保持可操作） |
| UI-R1：装机决策台 UI 重置（三件套组件 + 导航收缩 + 首页/方案页重做 + 辅助页统一） | ✅ 完成（分支 `feat/decision-bench-ui`；含收口轮：装配轨道 4×2 主区网格 / 核验台 <1200 内联 / projects+报告统一页头；247 单测 + 55 E2E + build；验收记录 docs/design/rigmate-decision-bench-review.md） |
| M37：受约束的目录候选选择器 | 🔶 进行中（候选 catalogId 校验、理由保留、非法选择回退；待真实样本评测） |
| V1-C：联盟 API / OCR 报价单入口 / PostgreSQL | ⬜ |

## 4. 已完成里程碑

### M1（2026-09-20）Phase 0：第一条垂直切片
初始化 Next.js 项目与 Git；实现 `R-CPU-MB-001`（CPU/主板插槽）规则 + DIY 工作台页面 + API + 单元/E2E 测试。关键文件：`src/domain/rules/`、`src/app/page.tsx`。

### M2（2026-09-20）SQLite 持久化
应用服务从内存 Map 切换到仓储层（`src/infra/db/repositories/build-repository.ts`）；数据库客户端改为懒初始化单例（挂 `globalThis` 防 HMR 多连接）；`serverExternalPackages` 加入 better-sqlite3；增加"关闭连接重开后数据仍在"回归测试。

### M3（2026-09-20）八类配件 + 完整规则引擎
`build_items` 迁移到 `spec` JSON 列（幂等迁移：旧 socket 列数据并入后删除）；`src/domain/build/specs.ts` 定义八类规格 schema；实现全部 12 条规则（见 `src/domain/rules/engine.ts` 注册表）；报告按优先级排序；缺字段规则输出 `unknown` 并列出缺失项。

### M4（2026-09-20）项目管理与表单修复
页面加载自动恢复最近项目；历史项目切换器；表单草稿按类别隔离（`{label, fields}` 结构）。**修复过的 bug（勿回归）**：① 请求在途时返回值覆盖用户输入（现已 busy 时禁用表单）；② 型号输入框八类共用导致数据串台（现已按类别隔离）；③ 恢复逻辑覆盖用户正在输入的项目名（现已不回填名称/用途字段）。

### M5（2026-09-20）结果恢复 + 过期标记 + 删除
`check_runs` 增加 `items_snapshot` 清单指纹列；`GET /api/builds/[id]/check` 返回最近一次检查（对比指纹得出 `stale`）；`DELETE /api/builds/[id]` 级联删除项目/配件/检查记录；UI 增加结果时间、过期横幅、两步确认删除。

### M6（2026-09-20）Git 基线
全部代码推送到 GitHub（39 文件，main 分支）。远程为本机 `origin`，gh CLI 以 XyYpower 登录。

### M7（2026-09-20）UI F1 铺底（前端 UI 窗口）
按 `docs/PC_DIY_装机助手_前端UI设计_v1.md` §8/§5.3 落地第一批**纯增量** UI 基建：
- `src/ui/theme.css`：`--rm-*` 设计 tokens（五种语义色 + 深色基底），`globals.css` 已引入，零视觉影响；
- `src/ui/finding-model.ts`：状态语义映射（含 unknown=虚线幽灵）+ 六要素视图模型纯函数；
- `src/ui/components/`：`StatusChip` / `EvidenceStamp`（证据三件套）/ `FindingCard`（六要素诊断卡，预留画布联动 onFocusItems）；
- 新增 `tests/ui/finding-model.test.ts` 7 个用例，全量 58 通过；lint / typecheck / build 通过。

**未修改 page.tsx / category-form.ts**——避免与"预算字段录入"开发冲突；组件接线在三栏改造时进行。注意：现 page.tsx 本地 Finding 类型丢失了领域层的 dataDate/confidence/assumptions 字段，接线时用组件替换内联渲染即可补齐六要素。

### M8（2026-09-20）删除体验修复 + 历史可辨识
用户反馈"删除项目功能不好用"。排查结论：删除机制在数据库层正常，真问题是 **UI 无法体现删除发生了**——所有项目同名（默认名），删除后自动切换到的项目与被删项目同名同貌，看起来像没删。修复：
- 历史下拉每项带配件数与更新时间：`名字（N 配件 · MM/DD HH:mm）`，同名项目可辨识；
- 确认按钮文案带项目名：`确认删除「xxx」？再点一次`；
- `createProject` 现在会重置确认态（此前确认态跨新建残留，可能误删下一个项目）；
- E2E 增加删除持久化断言（删除后历史选项数 -1，刷新后仍保持）；
- 协同清理：按 ID 删除 6 个自动化测试生成的项目，保留用户真实项目（配件"9800X3d"）。
关键文件：`src/app/page.tsx`、`tests/e2e/diy-workbench.spec.ts`。

### M9（2026-09-20）前端重写落地：三栏装机台 + 深色主题 + 机器画布（前端窗口）
按 `docs/PC_DIY_装机助手_前端UI设计_v1.md` 与 §11 交接契约完成 F1 接线，**只改动冻结区文件**：
- `src/app/page.tsx`：三栏布局（左=项目+录入 / 中=机器画布+清单 / 右=诊断流）；状态逻辑零改动，§11 的 7 条功能契约全部保留；
- `src/app/globals.css`：整体切换深色硬件终端主题（蓝图网格底纹，消费 `--rm-*` tokens），含 1240px/860px 两级响应式；
- `src/ui/canvas/layout.ts`：画布布局引擎（纯函数）——spec 毫米数字 → 比例正确的机箱剖视；显卡限长/散热器限高/板型支持超差标红，缺规格部件渲染虚线幽灵件；
- `src/ui/canvas/build-canvas.tsx`：SVG 渲染（部件/限长限高标尺/图例/越界说明）；
- 诊断流接入 `FindingCard`（补齐数据日期/置信度/假设条件三要素，此前 page.tsx 本地类型丢失）与 `StatusChip`（计数章）；接入领域层 `Finding` 类型，删除页内降级类型；
- 测试：新增 `tests/ui/canvas-layout.test.ts` 8 用例；E2E 一处选择器改精确匹配（画布悬浮提示与清单行文案相同导致 strict mode 冲突）；**E2E 6/6 全绿**，lint/typecheck/build 通过，并经真实浏览器截图视觉验收。

### M10（2026-09-20）预算后端契约（前端无碰撞）
预算 UI 属于设计稿 F2「行情台」，本窗口只实现领域/数据库/服务契约，**没有修改前端重写冻结区文件**：
- `src/domain/build/budget.ts`：纯函数 `computeBudgetSummary`，按业务规格 §10.1 区分已计价/未计价；未知金额不按零元计入；返回 `pricedTotalCents`、`pricedCount`、`unpricedCount`、`unpricedLabels`、`differenceCents`；
- `build_items.price_cents`：SQLite 可选整数列，幂等迁移；仓储读写映射已补齐；
- `BuildItemInput` 接受可选 `priceCents`；`Build` 响应附带非持久化 `budgetSummary`，不破坏现有 API 消费者；
- `createBuild` 已有 `budgetCents`，现在服务响应会随项目返回预算汇总；
- 测试覆盖五种业务情况（全计价、部分未计价、无预算、超预算、空清单）+ 价格重启持久化；全量 **73 个单元测试**通过。

**前端接线契约（给 UI 重写窗口）**：项目响应里的 `budgetSummary` 直接可渲染 F2 §6.3：预算水平线=`budgetCents`、已计价金额=`pricedTotalCents`、未计价件数/标签=`unpricedCount/unpricedLabels`；未知件永远不能按 0 元画入估值曲线。录入价格时提交条目体 `{ category, label, spec, priceCents }`，金额单位为分，整数正数。



### M11（2026-09-20）WebGL 氛围背景 + 画布降级为尺寸核对示意（前端窗口）
与用户对齐后澄清：用户要的"3D 感"是**页面氛围背景**，不是 3D 画图功能（M9 的机器画布系方向误解产物）。本轮：
- `src/ui/ambient-background.tsx`：零依赖原生 WebGL 片元着色器背景——流动微光雾 + 游走辉光 + 蓝图网格 + 鼠标视差；DPR 上限 1.25、low-power、标签页隐藏暂停、`prefers-reduced-motion` 渲染静态单帧、WebGL 不可用回退 body 静态网格；挂在 `layout.tsx` 全局生效；
- 机器画布按用户选择降级：改名"尺寸核对示意图"移至清单下方，明示"规则示意图、非渲染图、不代表配件真实外观"；
- 门禁：lint/typecheck 通过，E2E 6/6 全绿，真实浏览器截图视觉验收；
- 接到 M10 的预算接线契约：下一步在右栏加预算汇总卡（budgetSummary / priceCents，单位分）。

### M12（2026-09-20）尺寸核对示意下架（前端窗口）
用户实际查看后判断该功能当前无用，决策成立：V1-A 手动录入阶段规格数据稀疏，画布绝大多数时候只显示虚线幽灵件。处置：
- `src/app/page.tsx` 移除画布面板（诊断栏编号 05→04），页面回到"清单 + 诊断流"两栏重心；
- `src/ui/canvas/`（布局引擎 + SVG 组件）与 `tests/ui/canvas-layout.test.ts` **保留休眠**；复活条件见前端 UI 设计文档 §5.2 状态注记——标准型号目录上线、尺寸规格可自动带出时再以小部件形式回归。

### M13（2026-09-20）仪器白主题 + 预算余量计（本窗口，前后端全栈）
用户反馈深色主题"有点大众"，定向：亮色、克制、去大众化。本窗口接手前端（M9-M12 交接完成，§11 冻结解除）：
- **主题换肤**：`theme.css` tokens 重调为「仪器白」——暖白面板 + 点阵底纹 + 发丝线 + 墨黑数字 + 仪器橙单一强调色；数字一律 tabular-nums；诊断卡/计数章经 `--rm-*` 变量自动换肤，组件零改动；
- **WebGL 微光氛围背景下架**：`layout.tsx` 移除挂载，组件留库休眠（它和黑底一起构成"大众 AI 面板"观感）；
- **预算余量计**（§10.1 + 设计稿 §6.3，PSU 余量表语言）：中栏新增仪表盘——四个读数（预算水平线/已计价/未计价/余量或超支）+ 刻度条（墨色填充=已计价，斜纹=未计价幽灵区间，25% 刻度线）+ 幽灵件说明；未设置预算时显示引导文案；
- **价格/预算录入**：配件表单加「价格（元）· 可选」（元→分换算，正数校验），清单行显示价格；创建项目表单加「预算（元）」；
- 测试：E2E 新增预算全链路用例（价格录入→未计价件→差额→刷新持久），**7/7 全绿**；全量 73 单元测试 + lint/typecheck/build 通过，真实浏览器截图验收。

### M14（2026-09-20）配件编辑 / 删除（本窗口）
补上最后一个影响实际使用的缺口：配件此前只能追加，录错只能删整个项目重建。
- **接口**：`PATCH /api/builds/[id]/items/[itemId]`（部分更新，类别固定）与 `DELETE`（两步确认由前端承担）；`ITEM_NOT_FOUND` 与 `BUILD_NOT_FOUND` 分别返回 404；
- **服务层**：`updateBuildItem` / `deleteBuildItem` —— 更新后状态回 `needs_confirmation`，`updatedAt` 刷新；清单指纹变化使旧检查结果自动标记过期（复用 M5 机制）；
- **表单编辑态**：清单行「改」→ 表单切到"编辑配件"，字段按类别反向回填（新增 `specToFormValues`，与 `buildSpecPayload` 互为逆操作），价格分→元回填；「保存修改」提交 PATCH，「取消编辑」还原；切换类别或项目自动退出编辑；
- **清单行操作**：每行「改 / 删」按钮（仪器风格小方钮），删除为两步确认（`删` → `确认删`），编辑中的行有橙色左边框高亮；删除仅删配件、保留项目；
- **测试**：服务层 +4（编辑后过期、类别不漂移、删除同步预算、ITEM_NOT_FOUND）；E2E +1 全链路（编辑主板 LGA1700→AM5 使阻断转通过、删除 CPU、刷新后持久）；**全量 77 单元测试 + 8 条 E2E 全绿**，浏览器实测编辑态与行内操作。

### M15（2026-09-20）版式 v2「仪器台」+ E2E 隔离（本窗口）
用户反馈"排版太丑"。此前是三栏并排的面板堆叠，竖向高度不齐、信息密度与视觉节奏缺失。本轮按设计文档意图重做版式：
- **顶栏承载身份与主操作**（对齐设计稿 §5.1）：品牌 + 标语左侧，规则引擎状态 + 主按钮「运行兼容性检查」右侧；
- **项目栏**：一行配置（历史项目 / 新项目名称 / 用途 / 预算 + 新建、删除），输入统一下划线式（instrument 语言，去边框盒感）；
- **预算仪表条**：从四块瓷砖改为整机仪表读数带——预算水平线 / 已计价 / 未计价 / 余量 + 刻度尺（墨色填充=已计价，超支转红压满）；斜纹幽灵区仅在存在未计价件时显示（语义修正：无未计价件时不该暗示"还有未知花费"）；
- **两栏主区**：左 1.3fr 装机单（**规格表**：类型 / 型号规格 / 价格 / 状态 / 操作 五列对齐 + 列头）与配件录入（字段两列网格），右 1fr 诊断流；
- **诊断卡**：左侧状态色条 + 结论行（右对齐规则号）+ 状态/日期/置信度元信息行 + 证据 + 待补充 + 假设 + 下一步（六要素齐备，密度提高）；
- **样式系统**：globals.css 全量重写为版式 v2 命名（topbar/projectbar/budget-strip/main/panel/colhead/item-row/finding），CSS 变量与语义色不变；
- **E2E 隔离**：测试改用独立端口 3100 + `data/e2e.db` + 独立构建目录 `.next-e2e`（`next.config.ts` 支持 `NEXT_DIST_DIR`），eslint/gitignore 同步忽略；并清理开发库中 21 个历史测试项目（保留用户真实项目）；
- 验证：77 单元测试 + 8 条 E2E 全绿；浏览器多状态视觉验收（无预算 / 超支 / 编辑态 / 用户真实项目）。

### M16（2026-09-20）版式 v3「技术规格单」：去 AI 味重构（本窗口）
用户反馈"AI 味仍重"。诊断出五类典型 AI 界面特征并逐条消除：
1. 满屏 micro-caps 英文小标签（BUILD SHEET / PART ENTRY / DIAGNOSTICS）→ 全部删除；
2. 所有内容装进带边框卡片面板 → **去卡片化**，改用发丝线分区（印刷规格单结构）；
3. 空状态图标 + 虚线框 → 收成一行安静的文字；
4. 圆角药丸 chip + 彩色底纹徽章 → 类别选择改**下划线标签页**，状态改纯文字；
5. 数字与正文同观感 → 价格/计数/规则号/时间/尺寸统一等宽字体（`ui-monospace` + `tabular-nums`）并右对齐。

结构重排：报头（品牌 + 规则引擎状态）→ 项目栏（新建/切换/删除一行）→ 标题行（项目名 + 用途/更新时间 + 主检查按钮）→ 数据行（预算/已计价/未计价/余量，等宽数字）+ 细标尺余量尺 → 两栏发丝线分区（清单规格表 / 诊断条款）。
诊断改为**报告式条款**：左侧页边状态词（阻断/警告/待补充/通过）+ 右侧结论、规则号、数据日期与置信度、证据、建议动作。
CSS 变量与语义色不变（`--rm-*` 体系延续）；`finding-card` / `status-chip` / `evidence-stamp` 同步改为版式 v3 类名。
验证：77 单元测试 + 8 条 E2E 全绿（修正一处文案锚点：结果时间冒号回归）；浏览器多状态视觉验收（无预算 / 有预算 / 超支 / 诊断条款 / 用户真实项目）。

### M17（2026-09-20）标准型号目录 v1（本窗口）
- **种子目录**：`src/domain/catalog/seed.ts`——8 类 34 条高频型号。数据纪律：每条目只带公开资料可靠的高置信字段；GPU 只带官方 TDP/供电接口不带板卡长度，物理尺寸拿不准的故意缺省（遵循"绝不猜"）；加载即按类别 schema 校验，坏种子直接抛错；
- **检索**：`searchCatalog`（类别过滤 + 名称/别名大小写不敏感模糊匹配 + 条数上限）；`GET /api/catalog?category=cpu&q=9800`；
- **录入集成**：配件表单新增「从目录选择型号」下拉——点选自动带出型号与已核规格（`specToFormValues` 反向回填），来源记入条目 `source=catalog:{id}`，清单行显示「目录型号」标记；未选即手填，规格 §8.3 三档的最小实现；
- **测试**：目录 schema 全量校验 + 检索 6 用例；E2E +1（点选 → 字段回填 → 加入清单 → 来源标记）；全量 83 单元测试 + 9 条 E2E 全绿；
- **E2E 确定性加固**：新增 `scripts/reset-e2e-db.mjs`，Playwright 启动服务前重置 `data/e2e.db`，消除跨运行残留导致的恢复断言漂移；
- 浏览器实测：点选 9800X3D 后插槽 AM5 / TDP 120 自动带出。

### M18（2026-09-21）数据库迁移版本检测（本窗口）
`migrate.ts` 从"一大段幂等函数"重构为**版本化迁移**：
- `schema_version` 单行表（id=1, version, applied_at）；`MIGRATIONS` 数组按版本升序（v1 核心表 / v2 build_items 规格列 / v3 items_snapshot / v4 catalog_import_runs）；
- 只执行 `版本 > 当前` 的迁移；每步 `up()` 成功后才推进版本号——中途崩溃下次启动重跑同一步，因此**每个 up 必须保持幂等**（纪律写进文件头注释）；
- **降级拒绝**：数据库版本高于代码（回滚过代码）时拒绝迁移并不动 schema，console.warn 提示，避免旧代码写坏新库；
- 启动日志：每步迁移与最终版本均输出 `[rigmate-db]` 前缀日志（`npm run dev` 终端可见）；
- 无版本表的历史库自动从 v1 全量幂等跑一遍对齐（真实开发库已验证：用户数据无损，版本落 v4）；
- 测试 5 用例（全新库 / 幂等重跑 / 历史库升级含旧 socket 数据并入 / 只跑缺失步骤 / 降级拒绝）。

### M19（2026-09-21）BuildCores 目录导入器（本窗口）
按 ADR §8.1 六道工序实现（schema 校验→字段映射→缺字段缺省→来源与许可证记录→版本固定；大陆 SKU 适配留给人工种子）：
- **数据调研**：逐类读取上游 `schemas/*.schema.json` + 真实样本（socket 是 `LGA 1700` 带空格、主板板型 `Micro ATX`、PSU 连接器键小写 `pcie_12vhpwr`、CPU tdp/ppt 并存、PSU 只有 6+2pin 字段等差异全部按真实 schema 处理）；
- **导入器**（`src/infra/catalog-import/` + `scripts/import-buildcores.ts`）：离线读取本地克隆（不联网）；**上游 commit 是硬要求**（非 git 克隆必须 `--commit` 指定，否则拒绝导入）；`npm run import-catalog -- --source data/buildcores-open-db`；
- **产物 = 本地数据层**：`data/catalog/buildcores.json`（provenance + 26,121 条，gitignore 与 DB 同等对待——几万条生成数据不进 src/仓库）；运行时按需加载 + 进程内缓存 + 加载即校验（坏条目抛错）；
- **审计**：v4 迁移新增 `catalog_import_runs` 表（commit/许可证/计数/错误样本），每次导入一行；
- **字段映射**（`map.ts`，纯函数）：socket 剥空格大写（LGA 1700→LGA1700）、板型四档映射、M.2 PCIe→m2_nvme、6+2pin 计 8pin、12V-2x6 并入 16pin 计数、CPU tdp 优先 ppt 兜底、**水冷不带高度**（限高规则语义针对风冷）；缺字段一律故意缺省，绝不猜；
- **导入结果**：26,206 文件 → 26,121 条导入 / 85 跳过（无可映射规格，多为存储接口识别不了）/ **0 错误**；
- **UI 两处**（真实浏览器验证时发现的必要补充）：
  1. 目录署名行（ODC-By 要求随数据展示）：目录下拉下方安静小字「目录含 BuildCores OpenDB 导入 26121 条 · commit 4bbac3c · ODC-By 1.0（须保留署名）」；
  2. **目录关键词检索框**：导入万级条目后下拉前 30 条根本翻不到具体型号——新增检索输入（防抖 250ms 走 `q` 参数），空关键词回落种子+前 30；
- **修复表单校验 bug**：计数类字段（8pin/12VHPWR/M.2/SATA/x16 槽）此前按"正整数"校验，导入数据里"仅 12VHPWR 供电的显卡 8pin=0"是事实——`FieldDef` 新增 `count` 类型（非负整数），7 个字段改用，补 4 个单测（含 0 值往返）。


### M20（2026-09-21）目录批量录入工具·方案A：CSV 模板 + 导入命令（本窗口）
解决"国内型号无法不写代码就进目录"的录入瓶颈（用户明确反馈）：
- **模板生成**：`npm run catalog-template` → `data/catalog/人工目录模板.csv`（带 BOM，Excel 双击不乱码），**预填 49 行**来自 samples/目录收录候选.md 的型号清单——型号/类别/别名/确定字段直接填，没把握的字段留空（空 = 不带出，绝不猜）；
- **导入命令**：`npm run import-manual`——中文表头宽松解析（值写人话：mATX/AM5/NVMe 自动归一化）、逐行校验、**任何一行有问题整包拒绝并逐行报错**（数据用户可修，不放坏行）；同类别同名原地更新保留 id（可重复导入）；
- **产物与加载**：`data/catalog/manual.json`（本地数据层，gitignore）；运行时三层合并 **种子 → 人工 → BuildCores**（无关键词下拉里越靠前越相关）；加载即校验，坏条目抛错；
- **审计**：复用 catalog_import_runs（upstream_commit = "manual"）；
- 实测：49 条导入成功，检索「速虎」「无界」均命中人工条目，BuildCores 署名不受影响；
- 方案 B（网页目录管理页）留作后续"随手加"入口，数据通道已由 A 打通。

### M21（2026-09-21）全系统视觉母版（本窗口）
按用户要求"先出图、后开发"，为整个系统生成 12 张 SVG 视觉母版 + 同名开发注释（`docs/design/`）：
- **视觉系统文档** `00-visual-system.md`：tokens、语义五色、反模板规则、网格与断点；
- **F1 八板**：空项目 / 正常态（4 件已计价）/ 阻断诊断（R-GPU-CASE-001，336>320）/ 待补充主导（unknown 一等公民）/ 预算三态 / 过期+编辑+检查历史 / 报告页图纸风（规划）/ POST 检查仪式（规划）；
- **F2 三板**：行情台关注列表（新鲜度灯）/ 快照时间线（散点、无预测线）/ 证据台账（追加式可复核）；
- **F3 一板**：装机副驾（七事件卡、proposal 确认、LLM 降级态、解释标识）；
- **索引** `docs/design/README.md`：主线声明、画板索引、八条硬约束、开发对照；
- 生成脚本 `scripts/generate-visual-masters.py` 可复现；修复了 SVG font-family 属性引号转义导致的 XML 解析错误（12 张全部通过 minidom 校验）；
- 约定：**先改图再改代码**；后续每个页面的开发以对应母版为验收基线，改版后浏览器截图对照。

### M22（2026-09-22）系统布局第一步：导航壳 + 硬件中心（本窗口）
按 `docs/design/10-系统布局规划.md` 迁移路径第一步：
- **导航壳**：`src/ui/components/nav-shell.tsx`（client，usePathname 高亮），挂 `layout.tsx` 全局；四区 = 装机配置/硬件中心/方案库/证据台账，未实现区带"规划中"灰标并指向占位页；
- **占位页**：`/projects`、`/evidence`（静态，注明规划内容与文档出处）；
- **目录总览 API**：`GET /api/catalog/overview`——三层来源计数/导入时间/署名（纯组装逻辑在领域层 `domain/catalog/overview.ts`，2 单测）+ `listCatalogImportRuns`（审计表读取，仓储层新增）；
- **检索带来源标记**：`/api/catalog` entries 附 `source: seed|manual|buildcores`（非破坏性）；
- **硬件中心页** `/hardware`：来源三行（含 ODC-By 署名链）、类别覆盖矩阵（条目/有规格/按来源分列）、导入审计表、目录检索（与工作台共用 API，显示来源）；
- **实测发现并修正**：风魔 5060Ti 用 8pin 非 16pin（BuildCores 双条目）；FV160/U503/魔蛇为 mATX 系机箱（板型修正）；
- **E2E 新增** `tests/e2e/navigation.spec.ts`（导航四区可达 + 硬件中心渲染 + 检索命中人工条目含来源标记）；**118 单测 + 10 E2E 全绿**；浏览器截图验收（导航高亮/矩阵/署名正确）。
- **教训（重要）**：① E2E 与 dev server/构建同机并行会触发超时雪崩（4.3 分钟 vs 静默 29 秒），两个"假失败"由此而来——跑 E2E 前清场；② IAB（内置浏览器）click 管线在 /hardware 页出现定位超时的环境怪病，curl/E2E 均正常——以 E2E 为准。


### M23（2026-09-22）系统布局第三步：方案库 /projects（本窗口）
- **项目列表页**：`/projects`（client）——GET /api/builds（自带 items 与 budgetSummary，零新后端）；列 = 项目/用途/配件/预算/已计价/更新/打开，最近更新在前；空态与加载失败态各自成行；
- **打开 = 跨页直达**：工作台初始加载支持 `?project=<id>`（URLSearchParams），命中则载入该项目并提示"已从方案库打开"；无参数行为不变（恢复最近项目）；
- **导航**：方案库 ready（去灰标），证据台账仍占位；工作台 masthead 保持原样；
- **整机复核**：入口卡占位（V1-B，需自由文本解析器设计）；
- **E2E**：navigation.spec 更新（证据台账占位断言 + 新增方案库往返用例：工作台建项目加配件 → 列表出现 → 打开 → 工作台载入该项目）；**118 单测 + 11 E2E 全绿**；浏览器截图验收。
- 教训补记：E2E 自己写错类别未切换（CPU 页填额定功率）——测试失败先看快照里"页面长什么样"再改断言。


### M24（2026-09-23）报告导出 /builds/[id]/report（本窗口）
三步流"选配件 → 检测兼容 → 导出方案"的第三步闭环：
- **报告页**（client，零新后端——并行取 GET /api/builds/[id] 与 /check）：图框标题栏（RIGMATE · 装机方案检查报告 + 项目名/用途/检查时间/报告生成/结论状态含过期提示）→ 摘要数据行（配件/已计价/未计价/预算/余量，等宽）→ 装机清单规格表 → 兼容性诊断条款（按 阻断→待补充→警告→通过 分组，复用 finding-model 六要素）→ 数据与说明（可追溯声明/目录署名 ODC-By/不做价格建议）；
- **红线**：不压缩成单一总分（M21 板 07）；无检查时诚实输出"尚未运行兼容性检查"而非空报告；
- **入口**：工作台诊断区"查看报告 ↗"（有结果时出现）+ 方案库每行"报告"链接；
- **打印**：@media print 隐藏导航与操作条，白底，浏览器打印即 PDF；
- **E2E** report.spec 2 条（阻断条款上报告 + 未检查空态）；**118 单测 + 13 E2E 全绿**；浏览器截图验收（图框/清单/数据行正确）。

### M26（2026-09-23）证据台账 /evidence（本窗口）
价格证据的录入与台账（规格 §8.2，ADR §8.2）：
- **v5 迁移**：price_evidence 表（category/product_name/price_cents/price_basis/source_type/platform/shop/condition/evidence_url/note/captured_at/created_at）；LATEST_SCHEMA_VERSION = 5；
- **领域校验**：`domain/price/evidence.ts` priceEvidenceInputSchema——价格正整数、类别白名单、型号必填；sourceType 枚举 V1 仅 manual_entry/user_submission；
- **仓储**：price-evidence-repository——**追加式**（只 insert + 查询，无改删接口）；列表按 captured_at 倒序，支持类别/关键词过滤；
- **API**：GET/POST /api/evidence（POST 强制 sourceType=manual_entry，服务端 schema 校验逐字段报错）；
- **页面**：/evidence 替换占位——录入表单（类别/型号/价格/口径/渠道/店铺/成色/证据链接）+ 台账表（时间/类别/型号/价格/口径·渠道·店铺/成色/证据链接）+ 类别过滤按钮组；
- **E2E** evidence.spec 2 条（录入→台账可见→类别过滤；非法价格拒绝且不写库）；**126 单测 + 16 E2E 全绿**；浏览器验收（注意：改 migrate.ts 后 dev server 必须重启，否则新表不存在、页面报加载失败——本次实际踩到）。

### M27+M28（2026-09-23）产品方向重校准 + 目标驱动垂直切片（本窗口）
用户定向："产品应偏向 agent 系统——用户说'2 万白色海景房剪辑+游戏'就能自动搭配，兼容检查应自动进行而非让用户逐项填写"。执行分两步：

**M27 文档重校准（只改文档，不动代码）**：
- 业务规格升级 V2（产品定义/三种入口/DesignRequest-Proposal-Build 对象模型/Agent 事实边界/来源等级 verified_catalog·user_input·price_evidence·model_experience·unknown/最小追问原则/RAG 策略/验收主链路）；
- ADR §1/§6 重写（目标驱动入口、agent/tools/skills 目录规划、垂直切片先行、RAG 边界）；系统布局规划 v2（开始配置/我的方案/方案工作台/硬件资料/价格证据/高级 DIY 六区）；视觉母版改为"仪器白 / 方案工作台"（结果优先、渐进披露）；README 重写。

**M28 垂直切片（不依赖真实模型）**：
- **领域层**：`src/domain/design/intent.ts`（正则意图解析：预算"2 万/2w/8000"、用途 剪辑/游戏/开发/办公、外观 白色/海景房/静音/RGB、已有件、约束；信息不足返回 needs_input）+ `proposal.ts`（预算分档候选：<1.4万 9600X/4060/650W，1.4-2.3万 9800X3D/4070S/850W，≥2.3万 4090 档；按型号经验估算价格区间；预算位置写进取舍说明；runBuildChecks 自动校验）；
- **契约层**：`src/contracts/design.ts`（DesignRequest/StructuredIntent/DesignProposal/ProposalItem/AgentRun/AgentEvent 全 Zod，sourceLevel 五级，compatibilitySummary 四态 ok/attention/conflict/unknown）；
- **数据层**：v6 迁移五表（design_requests/design_proposals(含 accepted_build_id)/proposal_items/agent_runs/agent_events），design-repository 追加式保存运行与事件；
- **应用层**：`application/design/service.ts`——createDesignRequest（信息不足→追问态，不硬凑方案；正常→理解/检索/组合/校验/完成五段事件流）、acceptDesignProposal（幂等：重复接受返回同一 build；兼容冲突 409 拒绝，allowConflicts 仅供"自己调整配置"显式进入 DIY；接受后 createBuild+addBuildItem+checkBuild 自动跑检查+追加 accepted 事件）；
- **页面**：`/` 新首页（大输入框 FormData 原生提交——规避受控输入事件同步问题，预算可选，最近方案列表）；`/design/[id]` 审阅页（方案主视觉：预算区间/兼容四态/分项依据/需要确认项，Agent 活动流侧栏，依据折叠）；869 行旧工作台迁至 `/diy`，`?project=` 直达保留；导航壳改五区（开始配置/我的方案/高级 DIY/硬件资料/价格证据）；
- **E2E**：design.spec 2 条（主链路：输入→方案→接受→/diy 载入；信息不足→追问态）；diy-workbench/report/navigation 全部迁移到 /diy 或重写为新导航契约；**130 单测 + 17 E2E 全绿**；
- **踩坑**：① IAB（内置浏览器）对受控 textarea 的 fill/type 不触发 React 状态同步（DOM 有值但 state 不更新，按钮禁用）——E2E 真浏览器正常；改为 FormData 原生提交 + name 属性兜底，按钮仅 busy 时禁用；② IAB screenshot 命令超时 30s——以 E2E 为准（M22 已有同类记录）。

### M29（2026-09-23）自有规格库落库（本窗口）
用户定向："自己建一个数据库，把 8 大件的决策信息清洗整理存起来直接用；新品不是天天有，出了再录；不过度收集参数，用户想了解细节就给商品页链接（京东只链不爬）"。

- **v7 迁移**：`canonical_products` 表（id/类别/名称/别名 JSON/决策规格 JSON/来源/ref_url）+ 类别索引；加载与写入双端都过类别 Zod schema（坏数据不上线）。ADR §8.1 的四表拆分推迟到检索升级 SQL/FTS 时再做（当前进程内 substring 检索，拆表无消费方）。
- **仓储** `catalog-repository.ts`：upsert first-wins（种子→人工→BuildCores 顺序，同 id 先到先得，人工精选优先于批量）；**补缺更新** `mergeCatalogUpdates`——只填空位、绝不覆盖已核字段、refUrl 只在为空时写、目标 id 必须已存在（新品不允许外部数据源静默创建）；补丁值非法或键名不在 schema（疑似拼写错误）在门口整条拒绝。
- **运行时切换**：`loadSourcedCatalog()` 查库优先，库为空（未跑导入/全新 e2e 库）回退 JSON 三层合并，历史行为不变；`/api/catalog` 与方案生成服务已切换，entries 附带 refUrl。
- **入库 CLI**：`npm run catalog:db`（初始化，幂等可重跑，写 catalog_import_runs 审计）；`npm run catalog:db -- --update <file>`（ZOL 等补缺更新文件：{source, note, updates:[{id, specPatch, refUrl?, aliases?}]}，未命中 id 进报告走人工流程）。
- **商品页链接**：`src/ui/product-link.ts`——refUrl 优先，缺失时按型号拼京东搜索链接兜底；硬件中心检索结果的型号名与方案审阅页每个配件均带"商品页 ↗"。
- **数据红线修订**（业务规格 V2 §11.3 + 本文档 §9.4）：ZOL 等公开参数媒体允许离线限速导入决策字段（署名+时间+只补缺+不建新品）；电商平台绕反爬抓取继续禁止；价格不进规格库。
- **测试**：catalog-db.test.ts 6 条（first-wins/来源排序/补缺不覆盖/未命中与坏补丁拒绝/查库加载/写入校验）+ migrate 表清单；**136 单测全绿**。
- **UI 舒适度打磨（用户确认"不照搬 ZCode、借鉴 ai-elements"）**：首页目标输入加**起步示例条**（三条真实示例点击填入，借鉴 ai-elements 的 suggestion 模式）与生成中**步进指示器**（理解目标→检索目录→搭配方案，借鉴 loader 模式）；方案页加载态复用同一套 `.agent-progress` 语言。全部以 `--rm-*` token 手写实现，零新依赖，支持 prefers-reduced-motion。

### M30（2026-09-23）可插拔 LLM 意图解析（本窗口）
"模型只理解目标，事实仍归规则引擎"——LLM 的第一块正式职责：

- **适配器** `src/infra/llm/client.ts`：OpenAI 兼容 `/chat/completions`；`resolveLlmConfigFromEnv`（无 `RIGMATE_LLM_API_KEY` = 关闭）；`completeJson` 结构化输出（剥代码围栏 + Zod 校验，不合格按失败）；AbortController 超时（默认 12s）；失败不重试（快速降级优于等待）；错误信息永不含密钥。
- **LLM 意图解析** `src/application/design/intent-llm.ts`：中文提示词约束只回 JSON；输出 schema（budgetYuan/useCases/appearance/existingParts/constraints/region）；**表单显式预算优先于模型提取**；解析结果映射为 `StructuredIntent`（cents）。
- **编排接入**：`createDesignRequest` 异步化（API route 已 await）——配 key 走模型、失败/没配自动落回 `parseDesignIntent` 规则解析；活动流如实标注：`大模型（model）已解析预算、用途与偏好` / `大模型不可用（原因），已用本地规则理解目标` / `本地规则理解目标（未配置大模型）`；新增事实纪律事件 `候选、价格与兼容事实由本地目录和规则引擎核验，模型不参与事实判断`。
- **配置**：`.env.example` 新增 `RIGMATE_LLM_API_KEY / BASE_URL / MODEL / TIMEOUT_MS`（任何 OpenAI 兼容端点可用，含网关/中转）。
- **测试**：llm-client 9 条（配置默认值/剥围栏/服务报错/schema 拒绝/网络失败/超时中断/错误不含密钥）+ design-llm-intent 3 条（中文解析、显式预算优先、编造字段拒绝）+ design-service 2 条（无 LLM 全链路回归、接受幂等）；**150 单测全绿**。

### M31（2026-09-23）自然语言修订方案（本窗口）
"方案不是一次性产物，是持续对话的对象"——用户在方案页侧栏说调整要求，生成新版本并保留旧版：

- **规则式修订** `src/domain/design/revision.ts`：诚实边界明确——只处理两类最常见调整：**预算**（`parseBudgetRevision`：压到/控制在/改成 + 万/w/千/元；无单位仅认 ≥1000 的元值，"预算 1.5"这类歧义不猜）与**已有硬件**（"我已有电源"→ 该类别写回 existingParts）；识别不了的指令返回失败交上层如实告知。`existingPartCategories` 从描述推导排除类别（也供生成器使用）。
- **生成器支持排除**：`generateDesignProposal` 从 `intent.existingParts` 推导排除类别——已有硬件的类别不再生成购置候选，fitNotes 注明"已有硬件未计入购置清单，建议在高级 DIY 录入型号以参与兼容检查"。首次生成即生效（"已有电源"开头的目标不再推荐电源）。
- **LLM 修订** `reviseIntentWithLlm`：当前意图 JSON + 调整要求 → 改写后的完整意图（未提及字段由提示词约束保留）；输出同 schema 校验，不合格降级。
- **服务编排** `reviseDesign`：双轨理解（LLM 优先→规则兜底→都失败创建"追问"运行并保留原方案，说明当前能力边界）；成功则生成 version+1 新方案（仓储 `nextProposalVersion` / `markProposalsReplaced`，已接受版本不动），意图回写 `updateDesignRequestIntent`，自动重新校验。API：POST /api/design/[id]/revisions。
- **UI**：方案页侧栏"装机助手"新增调整输入框（.placeholder 示例：预算压到 1.8 万 / 我已有电源），反馈就近显示；追问消息同时出现在活动时间线与内联反馈。
- **测试**：design-revision 8 条（类别识别/预算解析含歧义拒绝/规则修订/诚实失败）+ design-llm-intent +2（LLM 修订改写保留、不合法输出降级）+ design-service +3（第 2 版与意图回写/无法理解保留原方案/已有硬件排除）+ design.spec +2 E2E（预算修订出第 2 版、无法理解诚实追问）；**162 单测 + 19 E2E 全绿**。踩坑：E2E 断言撞严格模式——追问消息在时间线与反馈区各渲染一次属预期，断言取 .first()。

### M32（2026-09-23）版本差异对比 + DIY 渐进披露（本窗口）
- **版本差异**：`domain/design/diff.ts` diffProposals（按类别对比相邻两版，未变化不出现；无上一版返回空——首版不把所有件当"新增"）；契约新增 `ProposalChange`（fromLabel/toLabel 可空），DesignResult 附 `changes`；仓储 `findPreviousProposal`（version 之下最近一版）；getDesignResult / reviseDesign 全部返回路径装配 diff。方案页 UI：第 N 版（N>1）且有变化时显示"相对第 N-1 版的变化"——`旧件(删除线) → 新件(加粗)`，新增/不再购置用文字标签。
- **DIY 渐进披露**：诊断区把 findings 拆为问题（阻断/待补充/警告）与通过两组——**有问题时**通过项折叠进 `<details>`（"通过 N 项 · 无需处理的结论已折叠"，点开查看）；**全部通过时**照常展开（干净结果不需要藏，也保住 E2E 对通过结论的断言语义）。计数章（阻断 N / 通过 N）始终完整可见。
- **测试**：design-diff 3 条（换件/移除与新增/首版为空）+ design-service 断言升级（跨档位修订 diff 含 4060、仅预算未跨档 diff 为空——"没变化就不造变化"、已有硬件 diff 标记不再购置）+ design.spec 修订用例升级（断言差异区含 4070 SUPER→RTX 4060）；**166 单测 + 19 E2E 全绿**。踩坑：diff 列表按 cpu→case 类别序，`.first()` 断言别假设显卡在前。

### M33（2026-09-24）产品化收口（本窗口）
- **检查历史时间线**：仓储 `listCheckRunSummaries`（最近 8 次检查的状态计数摘要，不带完整 findings）+ GET /api/builds/[id]/check/history + 服务 `getCheckHistory`；DIY 诊断区底部折叠区"检查历史 · N 次"（默认收起，时间 + 阻断/待补充/警告/通过计数），创建/切换/运行检查三处时机刷新；E2E 补断言（展开含"阻断 1"）。
- **品牌资产**：`src/app/icon.svg`（墨黑底 + 白色等宽 R + 仪器橙角标，Next 自动作 favicon）；删除 public/ 全部脚手架 SVG（file/globe/next/vercel/window），留 .gitkeep。
- **路由级状态页**：app/loading.tsx（quiet 步进指示）、error.tsx（重试 + 回首页，client）、not-found.tsx（回首页）；样式 .route-loading 体系。
- **部署准备**：Dockerfile（node:24-slim 两阶段，builder 含 better-sqlite3 原生编译工具链，VOLUME /app/data，RIGMATE_DB_PATH 指向卷）+ .dockerignore。**诚实注记：本机无 Docker 未实测构建，首次部署按需调试**。
- **真实浏览器视觉验收（8 状态，Playwright 截图人工比对）**：首页桌面/窄屏、方案 v1/v2-diff 桌面+窄屏、DIY 桌面/窄屏、方案库、404。**发现并修复真 bug：390px 窄屏导航文字竖排折行**（nav-shell 无移动端处理）——修复：导航允许换行平铺 + white-space: nowrap。
- **踩坑（环境非产品）**：临时脚本直接 playwright.launch 时页面客户端 fetch 挂起（SSR 正常、无 JS 错误、HMR ws 报 ERR_INVALID_HTTP_RESPONSE，疑与临时浏览器网络环境有关）；改用验证过的 Playwright Test 基建截图即正常——**视觉验收一律走 E2E 基建**。另：Git Bash curl 发中文 JSON 会 GBK 乱码（服务端正确收到乱码并诚实 needs_input），测试中文接口用 node fetch 或浏览器。

## 5. 代码地图

```text
src/
├─ app/                        # Next.js 页面与 API 路由（薄层，不写业务逻辑）
│  ├─ page.tsx                 # 目标入口首页（M28：自然语言输入 + 最近方案）
│  ├─ diy/page.tsx             # 高级 DIY 工作台（原逐项录入工作台整体迁移）
│  ├─ design/[id]/page.tsx     # 方案审阅工作台（M28：方案主视觉 + Agent 活动流）
│  ├─ api/design/…             # POST 创建目标 + GET 结果 + POST accept（幂等）
│  ├─ api/builds/…             # builds CRUD + items + check(GET=最近结果/POST=运行检查)
│  ├─ api/catalog/overview     # 硬件中心总览（M22）
│  ├─ hardware/ projects/ evidence/  # 资料区 + 方案库（含整机复核）+ 证据台账
├─ contracts/design.ts         # M28 共享 Zod 契约（请求/草稿/条目/运行/事件/兼容摘要）
├─ domain/                     # 纯业务逻辑，禁止依赖 DB/网络/模型
│  ├─ design/                  # M28：intent.ts（意图解析）+ proposal.ts（预算分档生成+自动校验）
│  ├─ build/                   # types/specs/fingerprint/budget（正式方案域，不变）
│  ├─ catalog/ + rules/        # 目录检索 + 12 条规则（作为 Agent 的后台工具复用）
│  └─ review/ price/           # M25 解析器 + 价格证据 schema
├─ application/
│  ├─ builds/service.ts        # 正式方案用例（接受草稿时复用）
│  └─ design/service.ts        # M28：目标→生成→审阅→接受 编排 + Agent 事件流
├─ infra/
│  ├─ catalog-import/          # 目录导入（BuildCores + 人工 CSV）
│  └─ db/                      # client + migrate(v6 五张 design 表) + repositories/(builds + design)
├─ ui/
│  ├─ category-form.ts finding-model.ts components/ canvas/   # 原有体系（/diy 与报告仍在用）
└─ (全局样式) app/globals.css  # 新增 home-page/design-page/proposal-item/agent-event 版式段
tests/                          # domain(49，含 design 4) + application(16) + ui(19) + infra(46) 单测
tests/e2e/                      # design(2) + diy-workbench(9) + navigation(2) + report(2) + evidence(2)
docs/                           # 业务规格 V2 / ADR / 布局规划 v2 / 视觉母版 / 本文档
```

## 6. 如何验证

```bash
npm run lint        # ESLint
npm run typecheck   # tsc --noEmit（strict）
npm test            # Vitest，130 个单元测试
npm run build       # Next.js 生产构建（含类型检查）
npm run test:e2e    # Playwright，17 条端到端（独立端口 3100 + 每次运行前重置 data/e2e.db + 独立构建目录 .next-e2e；⚠️ 静默机器上跑，见 §0）
```

全部通过才算完成。**Windows 环境注意**：Playwright 无头壳下载在本机超时过，E2E 用环境变量指定浏览器：`RIGMATE_E2E_EXECUTABLE_PATH='C:/Users/25128/AppData/Local/ms-playwright/chromium-1243/chrome-win64/chrome.exe'`（未设置时走 Playwright 默认浏览器，其他机器无需此变量）。

**数据库**：`data/rigmate.db`（已 gitignore）。表结构由 `migrateSchema` 版本化迁移自动创建（M18：schema_version 表，启动日志打印版本与每步迁移；数据库比代码新时拒绝迁移）。⚠️ 当前限制：dev server 运行中修改 `migrate.ts` 后，需重启 dev server 才会执行新迁移（迁移每进程只跑一次）。

**BuildCores 目录导入**（M19）：
```bash
git clone --depth 1 https://github.com/buildcores/buildcores-open-db.git data/buildcores-open-db
npm run import-catalog -- --source data/buildcores-open-db
# 产物 data/catalog/buildcores.json（gitignore），审计写入 catalog_import_runs 表；重启 dev server 后生效
```

**人工目录批量录入（M20）**：
```bash
npm run catalog-template   # 生成预填模板 data/catalog/人工目录模板.csv（49 行候选）
# 用 Excel 核对/补空（不确定留空），另存为「CSV UTF-8」
npm run import-manual      # 逐行校验，整包通过才写入；产物 data/catalog/manual.json
# 重启 dev server 后生效；目录三层合并：种子 → 人工 → BuildCores
```

## 7. 已知问题与技术债

1. **BIOS/CPU 支持规则（R-CPU-MB-002）未实现**——无可靠数据来源，规格 §9.3 允许；UI 已注明。
2. **配件编辑不允许改类别**（M14 有意设计：判别联合的 spec 结构依赖 category，改类别请删除后重加）；编辑/删除后旧结论正确标记过期。
3. **迁移无版本检测**——见上；计划加 schema_version 表 + 启动提示。
4. **历史项目无重命名**——同名项目现通过下拉中的"配件数 + 更新时间"区分（M8）；开发期测试数据已在 M8 清理；后续可考虑加重命名功能。
5. **切换项目后检查结果可恢复，但 findings 时间显示为绝对时间字符串**，排序用 ISO 比较已正确，无需处理——记录避免重复排查。
6. Playwright 配置 `workers: 1`（串行）——为保证"恢复最近项目"类测试的确定性，暂不改。
7. E2E 隔离已落地（M15）：独立端口/数据库/构建目录，不再污染开发库；`data/e2e.db` 会随运行增长，必要时手动删除即可。

## 8. 下一步计划（建议顺序）

长期路线的单一入口：`docs/superpowers/specs/2026-09-24-v2-product-design.md`。该文档定义最终产品、用户状态、事实链和 M34–M39 退出条件；每个阶段实施前另写小范围计划，依据上一阶段的真实反馈修订。

1. **M34 体验基线**：✅ 完成。新增 `src/ui/v2-workspace.css`；方案页调整输入从侧栏移到主结果下方；硬件资料页先讲类别用途再检索；保留既有可访问名称以避免回归。真实浏览器检查首页、方案页和硬件页；桌面与窄屏规则均保留。
2. **M35 工作台接线**：✅ 完成。`DesignResult` 回传全部版本；方案页可切换历史版本并明确只读；每件配置可展开来源级别、型号 ID 和价格口径；最新版本保留修订与接受动作。
3. **M36–M37 可信生成**：先补国内高频目录、字段完整度与来源审计；再用固定样本评测受约束候选选择器，确认模型只能在已检目录中提议组合，服务端验证并跑规则；保留规则式回退。
4. **M38–M39 产品化**：统一项目、DIY、报告与证据体验；Docker/目标环境部署实测、备份恢复、错误观测；邀请 5–10 名新手试用并修复高严重度问题。

## 9. 协同开发约定（与用户的约定，必须遵守）

1. **进度锚点习惯**：每完成一个大板块 → 更新本文档的"进度快照 / 里程碑 / 下一步"三节 → `git add -A && git commit -m "..." && git push`。这是用户明确要求的固定动作，不要遗漏。
2. **规格先行**：需求变更先更新业务规格文档（含版本记录），再改代码；代码与规格冲突时以规格为准并提醒用户。
3. **规则开发纪律**：每条规则必须覆盖四态测试（通过 / 冲突 / 缺字段 unknown / 边界相等值）；规则是纯函数，禁止读 DB、调模型、访问网络。
4. **数据红线（2026-09-23 修订，业务规格 V2 §11.3）**：自有规格库允许从公开参数媒体（ZOL 参数页等）**离线、限速导入决策字段**——必须署名来源+抓取时间，只允许"补缺"（绝不覆盖已核字段）、不允许静默创建新品；**继续禁止**绕过反爬/登录态抓取电商平台（京东只做搜索链接跳转，不抓取）；价格不进规格库，购买级证据仍走 manual_entry/user_submission，未来只接官方联盟 API 并落快照；无许可证数据集照禁。
5. **UI 修改必须真实验证**：改页面后用 Playwright E2E + 浏览器实际操作验证，不要只跑单元测试（历史上表单串台 bug 就是这样漏掉的）。
6. **新会话开工流程**：读本报告 → 读业务规格相关章节 → `git pull` → 开发 → 全量门禁 → 更新本报告 → push。

## 10. 环境备忘

- Windows 11 + Git Bash；Node v24；npm 11（本机另有 pnpm，项目统一用 npm）。
- 数据库路径环境变量 `RIGMATE_DB_PATH`（默认 `./data/rigmate.db`）；模板见 `.env.example`。
- 提交身份已配置：XyYpower / lilizhi134@gmail.com；远程认证走 gh CLI（keyring）。
- git 在 Windows 会提示 LF→CRLF 转换警告，无害，忽略即可。

## 11. 前端重写协同交接（2026-09-20 生效，重写落地前有效）

用户决定按 `docs/PC_DIY_装机助手_前端UI设计_v1.md` **重写前端**（另一 AI 窗口负责，已在 `src/ui/canvas/`、`tests/ui/canvas-layout.test.ts` 开工）。

### 文件冻结（本窗口严格遵守）
- 冻结：`src/app/page.tsx`、`src/app/globals.css`、`src/app/layout.tsx`、`src/ui/**`（theme.css / category-form.ts / finding-model.ts / components/ / canvas/）。
- 重写窗口可自由重组上述文件；但 `src/domain/`、`src/application/`、`src/infra/`、`src/app/api/**` 是功能契约，改前先在本文档登记。

### 重写必须保留的功能契约（对应 6 条 E2E 与用户已验证的流程）
1. 创建项目（名称 + 用途）→ 自动保存并出现在历史下拉；
2. 八类配件录入：类别切换 + 每类动态规格字段 + 型号名；提交体 `{ category, label, spec }`；
3. 表单草稿按类别隔离（切换不清空；成功加入后仅清空该类别）；
4. 当前清单展示与"已录入/待补充"状态、"N / 8 类"计数语义；
5. 运行检查 → 按 阻断/待补充/警告/通过 计数与排序展示（六要素：conclusion/evidence/missingFields/suggestedAction/ruleId）；
6. 刷新后自动恢复最近项目 + 历史项目切换下拉 + 最近检查结果恢复 + 过期横幅；
7. 删除当前项目：两步确认，确认文案带项目名。

### E2E 依赖提示
`tests/e2e/diy-workbench.spec.ts` 用 accessible name（可见文字）定位元素，并断言特定文案（"X / 8 类"、finding 结论原文、过期横幅、删除确认等）。重写后优先保留语义名称；若设计必须改文案，**同步更新 E2E**，完成后 `npm run test:e2e` 全绿才算交付；视觉验收按 UI 设计文档执行。

### 窗口分工现状（2026-09-20 更新：冻结解除）
- 前端重写已由原窗口完成并交接（M9-M12），**前端所有权移交本窗口**，文件冻结解除；
- 本窗口现负责前后端全栈开发；如再开新并行窗口，沿用 §11 的冻结/契约登记流程。

---

**版本记录**
- 2026-12-29 v4.60：**需求反推预算（`intent-v3`）+ LLM schema `null`/空串容错 + 服务端诊断日志**。排查用户实测会话 `d15ef43e`（「你认为i我想要直播打三角洲……想要直播稳定260帧率左右」）：① 首轮 `glm-5.3-flash` 实际上成功（2.29s）并因缺少显式预算追问；② 第 2 轮补 `1w` 触发「AI 理解目标这次没有成功」（`模型回复不符合目标格式`，同轮 `generate_advice` 也撞同错），因模型对可选字段输出 `null`/`""` 导致 Zod 严格校验拒绝。修复：① 新建 [intent-v3.ts](file:///d:/XyyWork/RigMate/src/application/agent/prompts/intent-v3.ts)（不改旧提示词，切换 [registry.ts](file:///d:/XyyWork/RigMate/src/application/agent/prompts/registry.ts)），新增 `recommendedBudgetYuan` / `recommendedBudgetReason`——用户给出具体游戏/分辨率/帧率/直播/本地模型规模或委托「按需求配」时，由模型按国内行情反推合理目标预算并把性能目标写入 `constraints` 传给下游，跳过机械追问直接出方案（宽泛请求仍简短追问）；② [intent-llm.ts](file:///d:/XyyWork/RigMate/src/application/design/intent-llm.ts) 与 [advice-llm.ts](file:///d:/XyyWork/RigMate/src/application/design/advice-llm.ts) 对 `null`/空串/`0` 等常见输出做容错预处理（仍严格拒绝 `"两万"` 等非法类型与 `price`/`spec` 等越权字段）；③ [client.ts](file:///d:/XyyWork/RigMate/src/infra/llm/client.ts) 仅在服务端日志输出 Zod 校验字段路径与原因（绝不泄露给用户时间线）；④ [narrative.ts](file:///d:/XyyWork/RigMate/src/domain/design/narrative.ts) 与 [service.ts](file:///d:/XyyWork/RigMate/src/application/design/service.ts) 在采用反推预算（限定 `2,000–100,000` 元）时如实说明估算依据与可调性，并消除补充轮重复 `phase: understanding` 事件；[intent.ts](file:///d:/XyyWork/RigMate/src/domain/design/intent.ts) 追问文案同步提示用户可直接给帧率/画质目标。新增 [intent-demand-budget.test.ts](file:///d:/XyyWork/RigMate/tests/application/intent-demand-budget.test.ts)。**验证**：`lint` 0 错误（7 既有警告）、`typecheck`、`test` **88 文件 / 759 单测**、`build`、`data-release-gate` **8/8**、`evals:design` **9/9**、`evals:recall` Recall@6 **96.2%** / MRR **0.962** / 空结果准确率 **100.0%**。
- 2026-12-29 v4.59：**三路语义路由 + 硬件咨询问答通道 `qa-v1`（对齐 Cursor / Perplexity / Sidekick 垂直 AI 体验）**。升级此前“非配机即报错/重配”的僵硬限制，支持自由硬件问答与方案质疑而不误触发整机重配：① **三路确定性路由** [revision-route.ts](file:///d:/XyyWork/RigMate/src/domain/design/revision-route.ts)：扩展 `classifyRevision` 覆盖无问号硬件对比、帧率/瓶颈/显存/电源咨询与「你用的什么模型」等自省问题（排除带明确修改动词的指令），新增 `isClearlyOffTopic`（含硬件关键词永不误判）与 `isPureConsultationInput`（首轮与方案前补充轮仅拦截纯咨询/无关话题，不误拦配机/填槽）；② **新版本化问答提示词与服务**：新增 [qa-v1.ts](file:///d:/XyyWork/RigMate/src/application/agent/prompts/qa-v1.ts)（不改旧提示词，注册至 [registry.ts](file:///d:/XyyWork/RigMate/src/application/agent/prompts/registry.ts)）与 [qa-llm.ts](file:///d:/XyyWork/RigMate/src/application/design/qa-llm.ts)（严格 JSON `answer/offTopic/suggestedActions`，注入当前配置模型名、方案快照的价格状态/兼容未知项、近期发言与规则锚点事实；坦诚标注非实时价格限制；无关话题礼貌引导回硬件）；③ **全会话接入与无回归兜底**：[service.ts](file:///d:/XyyWork/RigMate/src/application/design/service.ts) 抽离 `runHardwareQaTurn` 并接入首轮 `createDesignRequest`、方案后 `reviseDesign(question)` 与方案前补充轮（`!latest`）三处；未配置 LLM / 离线测试保留 100% 原有确定性说明与追问行为；[narrative.ts](file:///d:/XyyWork/RigMate/src/domain/design/narrative.ts) 与 [tool-renderers.tsx](file:///d:/XyyWork/RigMate/src/ui/session/tool-renderers.tsx) 新增 `hardware_qa` / `answer_hardware_qa` 标签，[session-timeline.tsx](file:///d:/XyyWork/RigMate/src/ui/session/session-timeline.tsx) 过滤多段回答空行。新增 [hardware-qa.test.ts](file:///d:/XyyWork/RigMate/tests/application/hardware-qa.test.ts) 并扩充 `revision-route.test.ts` 与 `agent-prompts-registry.test.ts`。**验证**：`lint` 0 错误（7 既有警告）、`typecheck`、`test` **87 文件 / 755 单测**、`build`、`data-release-gate` **8/8**、`evals:design` **9/9**、`evals:recall` Recall@6 **96.2%** / MRR **0.962** / 空结果准确率 **100.0%**。
- 2026-12-29 v4.58：**平衡模型智力与非实时数据时效边界（否定语境排除 + 跨档位显卡池释放 + `selection-v4`）**。顺着用户质疑深挖 `12:58` 会话 `89ee0eeb` 底层日志，发现并非模型不知 `5090` 贵，而是框架锁死了模型：① **否定语境拆句与排除**：[normalize.ts](file:///d:/XyyWork/RigMate/src/domain/catalog/normalize.ts) 新增 `splitPositiveAndNegatedClauses`（拆分替换句式 `把 A 换成 B` 与拒绝/嫌贵句式 `不要/别上/你疯了给我上/好几万/上不了`），[ranking.ts](file:///d:/XyyWork/RigMate/src/domain/catalog/ranking.ts) 仅在正向子句跑点名匹配，并在否定子句计算 `excludedIds`（显卡连同同芯片一并排除），`unmatchedModelPhrases` 亦仅看正向子句，杜绝用户骂「你疯了给我上 5090」却被误判为「你点名的 5090 已优先采用」；② **修复 `diversity` 漏读 `effectiveTier` + 默认显卡池单芯片上限 3 张**：BuildCores 非公卡此前没有 `spec.tier`，导致 `diversity` 跨档位补召回长期失效、主池 6 席全被同一芯片占满；修复后真实库「2w 直播+游戏」池同时含 `RTX 5080 (3) + RTX 5070 Ti + RX 9070 GRE + RTX 4070 + diversity(RTX 4070 Ti / RX 9060 XT)`；③ **新增版本化提示词 [selection-v4.ts](file:///d:/XyyWork/RigMate/src/application/agent/prompts/selection-v4.ts)**（旧版原文保留，切换 [registry.ts](file:///d:/XyyWork/RigMate/src/application/agent/prompts/registry.ts)）并在 [intent-llm.ts](file:///d:/XyyWork/RigMate/src/application/design/intent-llm.ts) 中为缺 `tier` 的非公卡透出 `effectiveTier`——明确告知模型 `verifiedPriceCents` 为非实时快照、为空绝非免费，要求结合当前国内市场常识权衡整机 8 件总价，不要无脑选最高档显卡。同步补充单测至 `catalog-normalize.test.ts`、`cn-brand-ranking.test.ts`，更新 `agent-prompts-registry.test.ts` 与 `adversarial.test.ts`。**验证**：`lint` 0 错误、`typecheck`、`test` 86 文件 **746 单测**、`data-release-gate` **8/8**、`evals:design` **9/9**、`evals:recall` Recall@6 **96.2%** / MRR **0.962** / 空结果准确率 **100.0%**。
- 2026-12-29 v4.57：**显卡预算硬封顶（彻底封堵 2 万预算误推 `RTX 5090` 与 `1300W 钛金电源`）**。排查用户截图「直播 + 游戏 · 2w 以内」被推 `MSI RTX 5090 32G` + `海韵 PRIME TX-1300 钛金` 根因：2 万档位基础 `gpu: 9`，叠加「游戏 +1」直接升到 `10` 且 `TIER_SLACK=1` 未封顶，导致无价格时把市场价 ¥30,000+ 的 `5090` 放进默认池；电源约束也在 `1.8 万` 截断。修复：① [budget-tiers.ts](file:///d:/XyyWork/RigMate/src/domain/design/budget-tiers.ts) 新增单一事实源 `gpuTierHardCap`（`<3.5 万` 硬封顶 `9` 档 `RTX 5080`，`≥3.5 万` 才放行 `10` 档 `5090 / 4090`）与 `budgetTierCapForCategory`，同步接入 `budgetTargetTiers` 与 `isOverBudget`；② [ranking.ts](file:///d:/XyyWork/RigMate/src/domain/catalog/ranking.ts) 在无价格打分惩罚、默认显卡候选池硬过滤（保留 `exact/alias` 主动点名）、大陆 `5090 D / 4090 D` 优先级微调及 `1.8–2.8 万` 电源约束（优选 `850W–1000W` 金牌/白金，惩罚 `1200W+` 与钛金）四处全面接线；③ [intent-llm.ts](file:///d:/XyyWork/RigMate/src/application/design/intent-llm.ts) 的 `budgetTierCap` 同步消费 `budgetTierCapForCategory`；④ 新增单测至 `budget-tiers.test.ts` 与 `cn-brand-ranking.test.ts`。真实库复测 2 万「直播 + 游戏」候选池现为：**显卡 6/6 全是 `RTX 5080` 非公卡（零 `RTX 5090`）**、**电源 6/6 全是 `850W–1000W` 金牌/白金（零 `1300W 钛金`）**。**验证**：`lint` 0 错误、`typecheck`、`test` 86 文件 **742 单测**、`data-release-gate` **8/8**、`evals:design` **9/9**、`evals:recall` Recall@6 **96.2%** / MRR **0.962** / 空结果准确率 **100.0%**。
- 2026-12-29 v4.56：**v6 桌面应用级双主题 UI 重构（告别网页感，Linear / Cursor / Vercel 气质）**。按用户确认的三项方向完成全站前端视觉与布局重铸（零业务逻辑/数据库/契约改动）：① **双主题一键切换**：[theme.css](file:///d:/XyyWork/RigMate/src/ui/theme.css) 建立完整的亮/暗双主题 `--wb-*` token（默认冷灰白亮色工作台，可选纯暗黑硬件控制台），新建 [theme-toggle.tsx](file:///d:/XyyWork/RigMate/src/ui/workbench/theme-toggle.tsx)（`useSyncExternalStore` + `localStorage`）挂入左侧栏底部，[layout.tsx](file:///d:/XyyWork/RigMate/src/app/layout.tsx) 内嵌首屏防闪烁 `data-theme` 初始化脚本；② **主色切换为专业靛蓝 Indigo**：亮色 `#4f46e5` / 暗黑 `#6366f1`，圆角收紧至 `8/6/4px`，弱化模糊阴影、改用 `1px` 精密切割线分层，同步更新 [icon.svg](file:///d:/XyyWork/RigMate/src/app/icon.svg)；③ **满屏分栏桌面应用骨架**：左侧 `220px` 导轨品牌头固定 `48px` 与全站 `48px` 顶栏横线严丝合缝对齐；[session-view.tsx](file:///d:/XyyWork/RigMate/src/ui/session/session-view.tsx) + [session.css](file:///d:/XyyWork/RigMate/src/ui/session/session.css) 重构为真满屏左右分栏（左滚动对话流+贴底一体命令输入条，右 `440px` 满高配置检视栏，去橙顶线与悬浮阴影）；[page.tsx](file:///d:/XyyWork/RigMate/src/app/page.tsx) 增设 `48px` 顶栏与工程点阵启动台；[globals.css](file:///d:/XyyWork/RigMate/src/app/globals.css) 与 [v2-workspace.css](file:///d:/XyyWork/RigMate/src/ui/v2-workspace.css) 清除全部网页窄带居中与负边距补丁，报告页 `@media print` 强制白底黑字工程图纸（暗黑模式下打印无损）。契约文档 [DESIGN.md](file:///d:/XyyWork/RigMate/DESIGN.md) 同步更新至 v6。
- 2026-12-28 v4.55：**清理坏名/非消费级内存 + 修复部分计价误报「估算在预算内」+ 封堵 ZOL 宽价差钓鱼低价污染**。回应用户测试「1w 预算打三角洲」截图反馈：① **ZOL 宽价差守卫**：[zol-quotes.ts](file:///d:/XyyWork/RigMate/src/infra/price-sync/zol-quotes.ts) 抽出纯函数 `summarizeZolMerchantPrices`（`≥3` 条且价差 `>1.5x` 时剔除极端离群点；最终仍有 `≥2` 条且 `max/min > 1.45` 时标记 `highSpread=true`），[sync-market-prices.ts](file:///d:/XyyWork/RigMate/scripts/sync-market-prices.ts) 将宽价差报价拦截为 `unreviewed` 待审，杜绝 2 家报价钓鱼低价+正常价取中点（如 `7800X3D` ¥1175+¥2339→¥1757）；② **部分计价诚实披露 & AI 估价标识**：[budget-ruler.tsx](file:///d:/XyyWork/RigMate/src/ui/workbench/budget-ruler.tsx) 与 [types.ts](file:///d:/XyyWork/RigMate/src/ui/workbench/types.ts) 在部分计价（如 2/8 件）且小计未超预算时强制返回 `unknown`（「部分已计价 · 无法判断」，仅小计已超预算时返回 `over`），绝不再误报绿色「估算在预算内」；[proposal.ts](file:///d:/XyyWork/RigMate/src/domain/design/proposal.ts) 同步修正 `budgetFit` 与 `unknowns`；[reference-price.ts](file:///d:/XyyWork/RigMate/src/domain/design/reference-price.ts) 将灰色参考价统一改标为 `AI估价 ~¥...` 并在悬停提示标明内存/固态近期波动大；③ **库内数据清洗**：备份 `data/backups/rigmate-2026-12-28T08-23-27.db` 后执行 [cleanup-ram-and-spread-quotes.ts](file:///d:/XyyWork/RigMate/scripts/cleanup-ram-and-spread-quotes.ts)——归档 **48 条** `hwagent` 内存（18 条服务器 ECC/笔记本 SO-DIMM/工包/DDR3 + 30 条虚构/错译/重复型号，含 `威刚 XPG 狩猎者`/`兰博基尼`/`幽光剑刃`/`幻锋`、全部 12 条 `十铖`、`宏碁掠夺者 毒刃/赫者/雷霆`、`芝奇 幻锋戟 Flare X5` 等，活跃精选 SKU 12,581 → 12,533），append-only 作废 **13 条** ZOL 宽价差污染报价与 **3 条**依赖它们的双源记录，并补跑天极网 CPU 同步（`7800X3D` 修正为 `¥2,499`、`7500F` `¥949`、`5700X` `¥879`、`14600KF` `¥1,419`）。**验证**：`lint` 0 错误、`typecheck`、`test` 86 文件 **740 单测**、`data-release-gate` **8/8**、`evals:design` **9/9**、`evals:recall` Recall@6 **96.2%** / MRR **0.962** / 空结果准确率 **100.0%**、`build` 全部通过。
- 2026-12-28 v4.54：**双源第三方行情交叉比价管线（ZOL 真实商家报价 × 天极网产品库）**。回应用户「不想手动粘贴、尽量多找几个第三方对比」：① 实测摸排更多公开站点：`product.yesky.com` 八大类全通、免登录无反爬且含单 SKU 报价；逛丢/慢慢买搜索页充斥多型号斜杠标题、套装与侧栏广告（牛奶/收纳柜），不适合无人值守入库；② 新建纯函数 [cross-compare.ts](file:///d:/XyyWork/RigMate/src/domain/price/cross-compare.ts)（偏差 `≤35%` 融合为 `consensus` 均价，`>35%` 标为 `divergent` 留待人工复核、绝不覆盖现有已审核价）；③ 新建 [yesky-quotes.ts](file:///d:/XyyWork/RigMate/src/infra/price-sync/yesky-quotes.ts)（排除区间价/套装/联名礼盒/停产，GB18030 解码、礼貌限速、遇 403/429 即停）与 CLI [sync-multi-source-prices.ts](file:///d:/XyyWork/RigMate/scripts/sync-multi-source-prices.ts)（`npm run prices:sync-multi`）。真实库先备份（`data/backups/rigmate-2026-12-28T07-57-38.db`）后运行：新增 **10 款双源一致融合价**（如 `14600KF` ZOL `¥1389` + 天极网 `¥1419` 偏差 **2.2%**、`9800X3D` 偏差 **9.7%**、`9700X` 偏差 **12.1%**）、**5 款双源分歧自动进待审**（7800X3D、265K、14700KF、14900K、皇家戟 DDR5-8400）、**30 款天极网补充**；当前库内有效已审核价格共覆盖 **80 款活跃 SKU**（CPU 29 / 主板 22 / 显卡 17 / 内存 6 / 散热器 4 / 机箱 2）。**验证**：`lint` 0 错误、`typecheck`、`test` 86 文件 737 单测、`data-release-gate` 8/8、`evals:design` 9/9、`evals:recall` Recall@6 96.2% / MRR 0.962 / 空结果准确率 100.0%、`build` 全部通过。
- 2026-12-28 v4.53：**ZOL 采集切换为仅抓 `price.shtml` 真实经销商「商家报价」+ `/evidence` 台账默认隐藏已驳回记录**。按用户核查反馈「ZOL 只有商家报价相对准确，参考价和京东挂价都不准」：① 实测对比太平洋电脑网（`_price.html` 144B 空页、`robots.txt` 503）、IT168/泡泡网（缺新款 SKU）、SMZDM（JS 反爬 `probev3.js`），确认合规公开渠道里 ZOL `price.shtml` 的 `price-href` 商家报价最可靠；② [zol-quotes.ts](file:///d:/XyyWork/RigMate/src/infra/price-sync/zol-quotes.ts) 新增 `parseZolCatalogList` / `zolPricePageUrl` / `parseZolMerchantPricePage` / `fetchZolMerchantPrices`（先查默认页，样本 <2 时补查上海/广东，不查北京防重复，遇 403/429 即停，零参考价回退）；③ [sync-market-prices.ts](file:///d:/XyyWork/RigMate/scripts/sync-market-prices.ts) 升级为两阶段按品类均衡采集 + 低价引流/异常偏离守卫（`<35%` 或 `>180%` 参考价降为 `unreviewed`）；④ `/api/evidence` 支持 `excludeRejected=1`，[/evidence](file:///d:/XyyWork/RigMate/src/app/evidence/page.tsx) 台账新增「审核状态筛选」默认隐藏历史已驳回的 180 条发售价。真实库先备份（`data/backups/rigmate-2026-12-28T07-36-51.db`）后入库 **50 条已审核商家报价**（CPU 20 / 主板 18 / 显卡 10 / 内存 1 / 散热器 1）+ **2 条涨幅异常内存自动进待审**（芝奇皇家戟 32GB `¥3894`、64GB `¥7749`），显著优于旧参考价（如 14600KF `¥2499 → ¥1389`、14700K `¥3499 → ¥1942`、Ultra 7 265K `¥3199 → ¥1487`、B650M 迫击炮 `¥1699 → ¥1104`、RTX 5060 Ti 16GB `¥4599 → ¥3994`、RTX 5070 `¥4599 → ¥3909`、RTX 5070 Ti `¥6799`）。**验证**：`lint` 0 错误、`typecheck`、`test` 84 文件 732 单测、`data-release-gate` 8/8、`evals:design` 9/9、`evals:recall` Recall@6 96.2% / MRR 0.962 / 空结果准确率 100.0%、`build` 全部通过。
- 2026-12-28 v4.52：**1 万档位校准 + 本地大模型场景感知排序（16GB+ CUDA / 64GB 内存 / 主流 B 系主板 / 750–850W 金牌电源）+ 修复 `gpuChip` 空格漏继承档位 Bug**。排查用户 15:21 实测会话 `4aeee034`（「预算1w，跑本地部署大模型」）：① `budget-tiers.ts` 原 1w 档位 `gpu: 7` 叠加 `/ai/` `+1` 后达到 `8`（`RTX 5070 Ti`），现校准 1w 档位为 `gpu: 6 / cpu: 5`，并拆分 AI 规则（本地大模型抬 `ram: +1` 到 64GB、不再误把 1w 显卡抬成 5070 Ti）；② `ranking.ts` 新增本地大模型硬权重（GPU `≥24GB +18` / `≥16GB +14` / `≤8GB -18` / NVIDIA CUDA `+8`；RAM 8k+ 预算下 `64GB+ +18` / `≤16GB -18`），补齐无价格时按预算约束电源瓦数/认证溢价（1w 优先 650–850W 金牌，重罚千瓦/钛金）与 ≤1.2w 优先 B 系主流主板（重罚 Z890/X870 等旗舰芯片组）；③ 实测顺手抓出重大数据 Bug：`BuildCores` 写 `"RTX 5060 Ti 16 GB"`（带空格）而 `hwagent` 写 `"RTX 5060 Ti 16GB"`（无空格），导致 `normalizeGpuChipKey` 漏掉 1,500+ 张非公卡的档位继承——已归一 `(\d+)\s+gb\b → $1gb`；④ `playbook.ts` 新增独立「AI 本地部署场景」决策卡。真实库 1w 本地大模型候选池实测现为：**6/6 全是 `RTX 5060 Ti 16GB` + 8/8 全是 `64GB DDR5` + 8/8 全是 `B850` + 6/6 全是 `750W–850W 金牌`**；同步更新 3 条旧 1w 档位断言。**验证**：`lint` 0 错误、`typecheck`、`test` 84 文件 731 单测、`data-release-gate` 8/8、`evals:design` 9/9、`evals:recall` Recall@6 96.2% / MRR 0.962 / 空结果准确率 100.0%、`build` 全部通过。
- 2026-12-28 v4.51：**消除重复追问（`intent-v2` + “外观无要求”守卫 + 多轮历史合并 + 硬防死循环）**。回应用户截图反馈「已经说了外观没要求，第 2/3 轮还在反复追问」：① `src/domain/design/intent.ts` 新增 `NO_APPEARANCE_PREFERENCE_RE` 与 `hasExplicitNoAppearance`，把「外观没要求 / 不考虑外观 / 外观无所谓」写入 `constraints:["外观无要求"]`，并收紧 `followupQuestionFor` 仅问真正缺失的预算或用途、不再顺带问外观；② 新建版本化提示词 `src/application/agent/prompts/intent-v2.ts`（`intent-v1` 原文保留不动）并切换 `registry.ts`，明确要求绝不重复追问已说条件、不顺带问外观、信息齐全不输出 `followupQuestion`；③ `src/application/design/service.ts` 在 `needs_input` 补问分支通过 `listAgentEventLog` 聚合全部历史 `user_message`（防第 3 轮忘掉第 2 轮）、拦截并替换模型仍提到“外观/颜值”的违规追问，并加**硬防死循环守卫**（预算已知且已追问过或用户说“不是说了吗 / 随便 / 直接配”时，直接以「综合实用」生成均衡方案不再拖延）；④ `tests/application/needs-input-followup.test.ts` 补齐 2 条回归测试。**验证**：`lint` 0 错误、`typecheck`、`test` 83 文件 726 单测、`data-release-gate` 8/8、`evals:design` 9/9、`evals:recall` Recall@6 96.2% / MRR 0.962 / 空结果准确率 100.0%、`build` 全部通过。
- 2026-12-28 v4.50：**修复 `needs_input` 补问轮次跳过 LLM 导致原地鬼打墙 + 补齐「生产力 / AI 本地部署」规则用途识别**。排查用户 15:07 实测会话 `513a807b`：① 第 1 轮已真实调用 `glm-5.3-flash`（2.58s，走 `.env.local` 配置的 Coding Plan 端点 `/api/coding/paas/v4`，因此普通按量现金账单看不到扣费），识别出 1w 预算 + 技嘉主板/显卡约束，因缺用途进入 `needs_input`；② 第 2 轮「生产力，跑ai本地部署的」和第 3 轮进入 `reviseDesign` 的 `if (!latest)` 分支，该分支此前**完全未接 LLM**，只跑规则，且规则词表不认「生产力」「跑ai本地部署」，造成 1ms 重复追问。修复：① [intent.ts](file:///d:/XyyWork/RigMate/src/domain/design/intent.ts) 补齐「AI 本地部署」与「生产力」两个非重叠规则识别模式（不污染「AI 绘图」）；② [service.ts](file:///d:/XyyWork/RigMate/src/application/design/service.ts) 在 `if (!latest)` 补问分支接入 `parseIntentWithLlm`（关思考 + 看门狗兜底），并以 `mergeFollowupIntent` 合并保留前轮已识别的预算/约束/外观/已有硬件；仍缺字段时也先落库新识别信息防丢失。新增回归测试 `tests/application/needs-input-followup.test.ts`。**验证**：`lint` 0 错误、`typecheck`、`test` 83 文件 724 单测、`data-release-gate` 8/8、`evals:design` 9/9、`evals:recall` Recall@6 96.2% / MRR 0.962 / 空结果准确率 100.0%、`build` 全部通过。
- 2026-12-28 v4.49：**撤回 ZOL 虚高发售价 + 接入拼多多多多进宝免费 API 客户端 + 电商搜索页粘贴清洗取均价**。用户指出 ZOL 价格实为发售价（如 9800X3D 仍标 ¥3799，实际拼多多/京东大促券后约 ¥2699）并要求基于真实电商价格，同时希望获知免费官方 API 入口：① **止损清理**：备份 `data/backups/rigmate-2026-12-28T06-43-56.db` 后执行 `scripts/purge-zol-msrp.ts` 将 180 条 ZOL `market_quote` 标为 `rejected`（保留审计历史不 DELETE）并清空对应 `ref_price_cents`，`loadPriceContext()` 归零；`scripts/sync-market-prices.ts` 改为默认仅写 `unreviewed`（须显式 `--force-verify` 才审核生效），防发售价再次污染预算。② **拼多多多多进宝免费 API**：新建 `src/infra/price-sync/pdd-client.ts`（`pdd.ddk.goods.search` MD5 签名、券后价计算 `min_group_price - coupon_discount`、套装/配件/错变体严格清洗）+ `scripts/sync-pdd-prices.ts`（`npm run prices:sync-pdd`，未配置凭证时输出免费个人申请引导）。③ **立即可用的电商搜索页粘贴清洗**：新建纯领域层 `src/domain/price/ecommerce-paste.ts`（解析京东价格前置/淘宝拼多多价格后置/单行三种粘贴格式，剥离评价/自营/满减等 UI 噪音，剔除套装/定金/配件/二手，支持指定目标 SKU 靶向取均价与多型号自动匹配）、`POST /api/evidence/ecommerce`（preview/commit，24h 去重 + 40% 跳变守卫）、`scripts/import-ecommerce-paste.ts`（`npm run prices:paste`），并在 `/evidence` 新增「电商搜索页粘贴取均价」分区（既有分区与标签全部保留）。**验证**：`lint` 0 错误、`typecheck`、`test` 82 文件 722 单测、`data-release-gate` 8/8、`evals:design` 9/9（`unsupported = 0`）、`evals:recall` Recall@6 96.2% / MRR 0.962 / 空结果准确率 100.0%、`build` 全部通过。
- 2026-12-28 v4.48：**零成本每周市场均价同步与新鲜度清洗管线（中关村在线公开行情）**。回应用户「不花钱、不追求最低价、只要 7 天内市场均价参考」需求：① **清洗与新鲜度领域层**（`src/domain/price/cleaning.ts` + `evidence.ts` 新增 `market_quote`）：八类合理价格区间守卫、截尾中位数（样本 ≥5 去首尾极值）、40% 异常跳变拦截、7 天/30 天新鲜度分层（`fresh` / `aging` / `stale`）；② **消费侧接线**：`listVerifiedPriceEvidence` 上限 500→5000；`loadPriceContext` 默认剔除 >30 天过期报价并标注 `freshness`；`ranking.ts` 改为 `≤7 天 +5` / `8–30 天 +2` / `31–90 天 +1`；`proposal.ts` 明确披露「7 天内市场均价参考快照」或超 7 天复核提示；③ **ZOL 公开列表采集与严格匹配**（`src/infra/price-sync/zol-quotes.ts` + `scripts/sync-market-prices.ts` / `npm run prices:sync`）：遵守 `robots.txt` 低频礼貌抓取（GB18030 解码、500ms 间隔、遇 403/429 即停），仅取单个 SKU 整数 `price-type`，严格拒收系列区间价（如固态 `359-1799`）与套装/暂无报价；对齐 `src/domain/build/specs.ts` 真实字段名并严格守卫芯片变体、DDR 代际、主板后缀/II/MAX、内存料号边界（防 `CM4X32GC` 误拆 `4×32`）、电源认证/裸瓦数作用域（仅 PSU 剥离）、散热子品牌线（`ROG`/`TUF`/`TX`/`PRIME`）与机箱 `Flow`/`Vision`/`EVO`；④ **真实库执行**（先备份 `data/backups/rigmate-2026-12-28T06-25-45.db`）：共抓 70 页，**180 条已审核市场均价入库**（CPU 68 / 主板 48 / 显卡 25 / 内存 14 / 电源 10 / 散热器 14 / 机箱 1 / 固态 0——固态列表页均为系列区间价，严守纪律不猜单容量价格），0 异常跳变；同步更新 `canonical_products.ref_price_cents` 与 `data/catalog/curated-ecommerce.csv`。**验证**：`lint` 0 错误、`typecheck`、`test` 80 文件 716 单测、`data-release-gate` 8/8、`evals:design` 9/9（`unsupported = 0`）、`evals:recall` Recall@6 96.2% / MRR 0.962 / 空结果准确率 100.0%、`build` 全部通过；8K/10K/15K 模拟均出 5/8 已计价方案（如 15K：7800X3D ¥3099 + B850M 迫击炮 ¥1499 + RX 9070 XT 极地 ¥5899 + 振华 Leadex III 850W ¥879 + AK620 G2 ¥399）。
- 2026-12-28 v4.47：**修复三项实测体验问题（高级 DIY 带当前方案 + 默认推具体品牌非公显卡 + GLM 短码防抄错 UUID）**。① **「进入高级 DIY」带入当前方案**：`proposal-card.tsx` / `session-view.tsx` / `design-workbench.tsx` 此前硬链 `<Link href="/diy">`，导致进入上一次历史项目；改为先幂等调用 `acceptProposal(proposal.id, true)` 保存当前方案，再跳 `/diy?project=<buildId>`。② **显卡默认剔除 FE 公版与无品牌参考卡**：`ranking.ts` 新增 `isReferenceOrFeGpu`（默认池优先具体品牌非公卡，全池仅参考卡时安全降级，用户点名公版不受限）+ 运行时只读同芯片档位参考 `effectiveTier`（绝不写回 `spec`/DB；接入 `budget-tiers.ts` 与 `intent-llm.ts` 档位守卫）。③ **修复 `glm-5.3-flash` 选件因长 UUID 抄错被守卫拦截**：日志实证 GLM 已真实调用且意图/建议/参考价均成功，唯独选件因 `bc-<36位UUID>` 抄错触发白名单拒绝；`intent-llm.ts` 新增 `createCompactSelectionIds` 双向短码映射（>24 字符自动转 `p-<category>-<n>`，返回后还原并继续严格白名单校验）。顺手修正 `tests/domain/catalog-bucketing.test.ts` 两处漏标 `category: "case"` 的测试样例。**验证**：真实 `glm-5.3-flash` 实测 1w 白色游戏装机 **8/8 类全选成功（14s）**；各预算档显卡全部为华硕/微星/技嘉非公卡（零公版）；`lint` 0 错误、`typecheck`、`test` 78 文件 707 单测、`data-release-gate` 8/8、`evals:design` 9/9、`evals:recall` Recall@6 96.2% / MRR 0.962 / 空结果准确率 100.0%、`build` 全部通过。
- 2026-12-28 v4.46：**中国大陆主流品牌优先排序（告别华擎字母序霸榜）**。用户反馈「系统几乎每次都推荐华擎 B850 钢铁传奇，国内用户不熟」——定位根因为同档位同归一化性能分下，`hw-mb-asrock` 按 `canonicalId` 字母序排在 `hw-mb-asus` / `hw-mb-gb` / `hw-mb-msi` 之前。修复：① `src/domain/catalog/brands.ts` 新增 `cnBrandMarketScore`（覆盖主板御三家及七大配件品类：`cn_tier1 +4` / `cn_tier2 +2` / `overseas -4`），并放行 ≥2 汉字中文品牌名开头匹配（解决 `manufacturer` 为空时漏掉“华硕/微星/技嘉/华擎”等两字品牌名）；② `src/domain/catalog/ranking.ts` 接入该权重（不盖过兼容阻断、预算控制、世代优先与用户主动点名），并将原始 `perfScore` 放到 `canonicalId` 字母序之前做同分决胜。③ 真实库 8 千 / 1 万 / 1.5 万 / 2 万四档实测主板 Top-3 已全部落在华硕 / 技嘉 / 微星（冰雕、小雕、迫击炮、重炮手、猛禽、大师），海外/小众品牌默认靠后但仍可主动搜索点名。**验证**：`lint` 0 错误、`typecheck`、`test` 78 文件 705 单测、`data-release-gate` 8/8、`evals:design` 9/9、`evals:recall` Recall@6 96.2% / **MRR 0.942 → 0.962** / 空结果准确率 100.0%、`build` 全部通过。
- 2026-12-28 v4.45：**一二线品牌现代消费级全量扩容（1,201 → 12,581 条活跃可用 SKU）**。回应用户"数据量太少，最少把一二线品牌弄全一点"：① 新建 `src/domain/catalog/brands.ts`（70+ 一二线品牌中英文名录）；② 新建 `src/infra/catalog-import/tier12-expand.ts`（独立于 `map.ts`，零破坏既有映射单测）：从本地 BuildCores OpenDB（ODC-By 1.0，S3）忠实提取一二线品牌现代消费级零售 SKU 的完整事实字段——主板 `chipset` + 带连字符脏展开/Key-E 安全阀的 `m2Slots`、显卡 `gpuChip` + `vramGb` + 非公长度 + 风扇标签、内存 `capacityGb/speedMhz/rgb`、固态 `capacityGb/pcieGen`、电源 `rating/modular/atxVersion`、散热 `coolerType/radiatorMm`、机箱 `caseStyle/侧透` 及显式 `color` / `mpn`；严格过滤 `legacy`/`out_of_scope`、`<16GB` 内存、`<500GB` 固态、`500W–1650W` 外非消费级电源。③ 实测踩坑即修：初版把裸品牌名写入 `aliases` 导致 `evals:recall` 中 `empty-psu-2000w` / `empty-case-c99` 误命中同品牌全系（空结果准确率 66.7%），已改为 `aliases` 仅保留精确 MPN 型号编码，重刷后恢复 100.0%。④ 新建 `scripts/expand-tier12-catalog.ts`（`npm run catalog:expand-tier12`）：先备份后事务升格 11,380 条 `partial→supported`（不碰 `verified`/`rejected`），八大类活跃可用量：CPU 433 / 主板 951 / 显卡 1,551 / 内存 3,576 / 固态 2,072 / 电源 2,160 / 散热器 721 / 机箱 1,117（总 **12,581 条**，含明确颜色 6,338 条，覆盖 70 个品牌）；同步重新导出 `data/catalog/curated-ecommerce.csv`。**验证**：`loadActiveCatalogEntries()` 冷启动实测 **181ms**；`lint` 0 错误、`typecheck`、`test` 77 文件 702 单测、`data-release-gate` 8/8、`evals:design` 9/9、`evals:recall` Recall@6 96.2% / MRR 0.942 / 空结果准确率 100.0%、`build` 全部通过。
- 2026-12-28 v4.44：**电商精选数据模型 + 热路径瘦身 + 真整机合价预算引擎（Schema v16）+ Stage 2 场景决策卡 `selection-v3`**。回应用户"爬不到权威数据、改用电商常用数据格式"与"不要笨重外置向量 RAG"的决策，在不丢弃 17 条兼容内核且不编造假价格的前提下落地：① **Schema v16**（`canonical_products` 新增 `color` / `tags` / `market_status` / `ref_price_cents` / `price_channel` / `price_updated_at` 及活跃复合索引）；`spec` 补齐可选电商筛选字段（RAM `capacityGb/speedMhz/rgb`、SSD `capacityGb/pcieGen`、PSU `rating/atxVersion/modular`、Cooler `coolerType/radiatorMm/rgb`、Case `caseStyle`），同步入 `decisionSpecs` 白名单。② **热路径瘦身 + 已有事实充实**：`catalog-repository` 新增 `loadActiveCatalogEntries()`（SQL 过滤非归档且 `verified/supported`），`service.ts` 改走 `loadActiveSourcedCatalog()`；真实库 26,167 条 BuildCores `partial` 冷数据标记 `market_status=archived`（保留历史与门禁）；`hwagent/map.ts` 忠实提取 JSON 内已有但此前丢弃的电商字段与明确颜色/卖点标签，刷入 1,179 条活跃行（884 条带标签）。③ **Excel 友好电商 CSV 工具**：新增 `src/infra/catalog-import/ecommerce-csv.ts` + `scripts/curated-catalog.ts`（`npm run catalog:export-curated` / `catalog:export-mainstream` / `catalog:import-curated`），已导出全活跃版 `data/catalog/curated-ecommerce.csv`（1,201 条）与现代主流精简版 `data/catalog/mainstream-300.csv`（纯函数 `src/domain/catalog/mainstream.ts` 剔除 `legacy`/`out_of_scope` 与 `<2021` 老型号，不动库内全量召回基线）。④ **真·整机合价预算引擎 + 结构化标签匹配 + 无 LLM 换件**：新增 `src/domain/design/budget-allocation.ts`（按用途分品类预算占比 + 已有硬件重分配）；`ranking.ts` 有价时按品类目标打分，并支持颜色/海景房/水冷/风冷/64G/2TB/全模组结构化匹配；`compose.ts` 新增选件余量守卫与 16 步确定性整机合价调优；`proposal.ts` 明确白色款不再误触发人工确认；`revision.ts` 支持「显卡换成 RTX 4060」类规则式点名换件。⑤ **Context Engineering（替代外置 RAG）**：新增 `src/domain/design/playbook.ts`（按意图确定性注入 ≤5 条场景决策卡）+ `selection-v3.ts`（`selection-v2` 原文保留，切换 registry 并透出 `scenarioGuidance` / `generationSummary` / `categoryBudgets` / `color` / `tags` / `generation`）+ `validateSelectionOutput` 接通 `sanitizeGenerationClaim`（禁止把 `prior`/`legacy` 说成“最新一代”）。⑥ **硬件资料页/API**：`/api/catalog` 支持 `activeOnly=1` 并透出 `color`/`tags`/`refPriceCents`，`/hardware` 补充来源中文名与轻量价格/颜色展示。同步更新 `tests/domain/design.test.ts` 与 `data/evals/design-selection-cases.json` 中 2 条旧"单件≤整机预算"假设（9,000 元整机按品类占比选 RTX 4060 而非 RTX 4070 SUPER）。**验证**：库已备份并升至 v16（26,167 条 BuildCores `partial` 已归档，1,179 条 `hwagent` 刷入真实电商字段，`mainstream-300.csv` 导出 346 条）；`lint` 0 错误（6 既有警告）、`typecheck`、`test` 76 文件 697 单测、`data-release-gate` 8/8、`evals:design` 9/9（unsupported=0）、`evals:recall` Recall@6 96.2% / MRR 0.942 / 空结果准确率 100.0%、`build` 全部通过。
- 2026-12-19 v4.43：**上线闭环：选件闭环 + 会话对话化 + 点名型号修复（A 线，2026-12-17 → 12-19；口径 = 小范围 Alpha，用户 2026-12-17 定）**。① **审计**：v5 换皮之后阻碍 Alpha 可用的不是视觉，是四件事——选件无视预算（库内已审核价格 0 条，规则路径每类取性能第一；「预算 1.5 万」→ 7950X + RTX 4090 FE + Z890，AM5 处理器配 Intel 主板，2 阻断）、冲突修复完全依赖大模型、事件契约没有"助手发言"（会话页是工具日志，一次会话 22 行 0 条助手发言，且泄露模型名 / 目录 slug / 规则号 / JSON 报错原文）、状态词错 + 首页假承诺与错误排序 + 类别词典 11 处不一致。② **预算档位门**（`400f6a5`，`src/domain/design/budget-tiers.ts`）：整机预算带 → 各类目标档位（目录 `tier` 1–10），按用途微调；排序时贴合目标档位加分、高出目标 1 档以上重罚（类别内没有达标候选时仍可降级取到）；有已审核价格的候选逻辑不变。**约束感知选件**（`27e6ae9`，`compose.ts`）：规则路径按排名逐件试、用同一套兼容规则当裁判，得分依次比 阻断 → 是否超出预算口径 → 警告。③ **确定性冲突修复**（`547a2b0`）：换件循环先问模型，模型给不出或换件未改善时由规则找不升档的替换，最多 2 轮；用户点名与已有硬件不替换；换件留痕用产品名（`repairs`）。④ **助手叙述**（内容落在 `fd19807` 里，见 v4.42 附注）：事件契约新增 `message`（载荷整段 JSON 存储，无需迁移）；`narrative.ts` 纯模板、模型零参与——复述目标 / 预算打法 / 搭配结果与价格依据 / 核验结论；失败行按步骤统一说法，原始原因只进服务器日志与 `fallback.reason`；提示词 `selection-v2` + 守卫 `tierCap`。⑤ **会话页对话式重排**（`6e5200f`，`DESIGN.md` 升 v5.1）：按轮分组、助手发言成组、过程折叠进「过程 · N 步」、状态词归入统一词表、追问只在时间线出现一次、<1200px 方案卡前置。⑥ **单一类别词典**（`8fe5de8`，`src/domain/build/category-labels.ts`）替换 11 处本地词典，格式化收拢到 `src/ui/workbench/format.ts`，页签 / 筛选统一「处理器 / 存储」。⑦ **首页**（`23ee268`）：「最近的方案」改按更新时间倒序（接口无排序，此前显示的是最早的 4 个）；删除「已核硬件目录」「价格有据可查」两行与现状不符的承诺。⑧ **点名型号修复**（`3d8f8f9`，2026-12-19，真实数据复验发现四处"点名什么却得到别的"）：前缀命中的变体守卫（点名 RTX 4060 曾得到 4060 Ti）；变体尾部补 `3d / x3d`（点名 7800X3D 曾得到 7800X）；中文名被整句包含的路径同样守卫（点名不存在的 9800X4D 曾冒充命中 9800X）；纯数字别名粘在别的数字上不算点名（点名 R7 9800X3D 时显卡曾被钉成 GTX 980——别名「980」在「9800x3d」里）；同是命中时贴得紧的排前（点名 245K 时 245K 排在 245KF 前）。点名相关的助手发言只说已经确定的事：进了方案说「已优先采用」，目录里没有可用条目（未收录，或资料不足过不了质量门）说「这次没有用上、先搭配了别的型号」，修订时点名了"已有硬件"类别里的型号说明不计入购置清单；沿用已有的核心硬件时预算打法不提它的档位。**真实数据复验**（库副本 + `.next-audit` + 3200 端口，不配模型，不写真实库）：「预算 1.5 万，玩 3A 游戏和剪视频，想安静一点」→ 7800X + B850 Pro RS + RTX 5080 FE + 64GB + T705 2TB + GX-850 + Dark Rock 4 + FLUX，15/15 通过（修复前 2 阻断）；「预算 1 万，玩游戏」→ RX 9070 XT，15/15；修订「预算压到 8000」→ v2（7600X3D + RTX 5070）15/15；点名 RTX 4060 / AMD Ryzen 7 7800X3D / 酷睿 Ultra 5 245K / R7 9800X3D 均选到点名的型号；点名互相不兼容的 7800X3D + Z890 HERO → 保留点名件、1 阻断，助手说明还有阻断没解决；点名「追风者 P200A」（目录里只有资料不足的条目）→ 如实提示这次没用上；已有显卡的创建与修订 → 复述「已有的 RTX 4060 显卡会沿用」，预算打法只说处理器。**验证口径（最终状态重跑）**：`npm run lint`（0 错误，6 条既有 warning）、`npm run typecheck`、`npm test` 682 单测 / 73 文件、`npm run build`、数据门禁 8 项、`evals:design` 9/9、离线召回（`evals:recall`，32 样本）Recall@6 96.2% 不变、MRR 0.917 → 0.942、空结果准确率 83.3% → 100%、全量 E2E 59 通过（静默机器）；会话页三档宽度截图（宽屏 / 窄屏 / 手机）核对了 就绪 / 已接受 / 追问 / 错误 四种状态（2026-12-18）。**没做 / 待办**：(a) 档位表是经验口径，高档位偏松——「预算 2 万，剪辑和游戏」会选到 RTX 5090（档位 10），现实成交价远超整机预算，要用真实成交价校准（1 万 / 1.5 万两档结果合理）；有已审核价格后预算校验也只是"单件价格 ≤ 整机预算"，不校验合价。(b) 已有核心硬件时，档位目标仍按整机预算算，不把省下的钱挪给其它类别。(c) 电源 / 散热器没有档位（导入时字母档位被丢），不参与档位门。(d) 规则路径的修订只认预算与已有硬件两类调整：「显卡换成 RTX 4060」会如实追问"没能理解"，换成指定型号需要配置大模型，或走高级 DIY。(e) 纯数字型号（"4090"）不形成型号短语，点名只能靠别名整句匹配；K / KF 这类单字母后缀变体不消歧（点名 245KF 时 245K 仍进 alias 桶，落位取 exact 所以结果正确）。(f) 召回样本 `typo-cpu-9800x3d`（"98003XD"）修复前后都未命中——现目录里 supported 的 9800X3D 没有短别名，样本是按 10 月的目录写的；属样本 / 目录演进问题，本线未改样本。(g) 带已审核价格的真实验证、真实大模型下的端到端评测（`evals:live`）待用户提供价格数据与 LLM key；历史会话没有 `message` 事件，只重排结构不补造发言。(h) CSS 覆盖层整理（`v2-workspace.css` 十轮覆盖）风险高收益低，单独立项；导入管线的批次标签词典与规则结论用词（「CPU 插槽…」）有意不在本轮范围。(i) `fd19807` 的提交归属仍待用户决定（见 v4.42 附注）。**提交**（全部未推送）：`400f6a5`、`27e6ae9`、`547a2b0`、`fd19807`*（含 A 线 22 个文件）、`6e5200f`、`8fe5de8`、`23ee268`、`3d8f8f9`。
- 2026-12-18 v4.42：**微星官网一手核验（C 线第二块）**。① **msi.cn 解析器** `src/infra/catalog-import/cn/msi-nuxt.ts`：按行结构取值（div 嵌套配对，值块窄屏重复标题先剥），英文长行与 AM4 老型号的中文短行都认；字段只从所属标签行取、带原文摘录，汇总数与逐槽明细对不上判歧义。纠正上一版一处说法：`__NUXT__` 载荷里的 `motherboardSpec` 在 SSR 阶段是空对象，HTML 行才是唯一的一手文本（不是"同样的文本也在载荷里"）。② **核验脚本** `npm run catalog:verify-msi`：型号是否存在以 msi.cn 产品 sitemap 为准（不含停产老型号，未收录的再试一次）；身份核对（Product Name = 数据集 name_en，写法差异走带理由的白名单；内存代次不同 = 另一版本，不当更正依据）；默认 dry-run，`--emit-corrections` 出裁定草稿，`--write` 自动备份后经审核链路录 S1 证据，库 / 数据集 / 官网三者不一致的板子跳过。③ **结果**：hw-agent 微星主板 52 块，37 块核对通过（32 完全同名 + 5 白名单等价），15 块中文站无此型号；294 个字段里修正前 **41 处与官网不一致**——x16 槽数 22（数据集按电气 lanes 记，只等于直连 x16 槽数；官网口径是物理 x16 长度槽，如 B850 TOMAHAWK MAX 1→3、Z890 ACE 1→3、B860M MORTAR 2→1）、M.2 12（如 Z890 ACE 4→5、Z690-P DDR4 4→2）、SATA 5、板型 1（Z890 ACE E-ATX→ATX）、芯片组 1（X870I EDGE TI EVO X870E→X870）。全部按官网更正后 294/294 一致，录入 **294 条 S1 证据 / 37 块板**（未复核 → `supported`，`verified` 待人工盖章）。两处官网给不出确定值如实留空：X870I EDGE TI EVO WIFI 的 M.2（页面汇总 1x、明细 3 个）置空；Z790 EDGE WIFI 页面没写插槽。④ **裁定机制**：`hwagent-review.json` 新增 `override` 类型（改映射后字段，守卫映射值；`value: null` 置空），`mapHwagentRecord` 可选传入 review；裁定现 67 条（exact 40 / replace 4 / override 23）。⑤ **字段口径写进 PLAYBOOK §16**。开发库备份 `data/backups/rigmate-2026-12-18T10-47-17-pre-msi.db` 后重导 + 补证。**没做 / 待办**：华硕 / 技嘉 / 华擎还没做（套路可照搬，asus.com.cn 可达）；`msi.ts` 的旧 `msiSpecPairs` 没接新解析器（`catalog:collect-cn` 仍按旧结构）；15 块中文站没有的微星板保持数据集值、无一手证据；GTX 20→RTX 等 GPU 字段与 Intel CPU 字段的官网复核。**验证口径**：`npm run lint`（0 错误；把并行线的 `.next-audit/` 构建产物与 `tmp-shots/` 加进了 eslint 忽略，此前全仓 lint 因它们报 428 个错误）、`npm run typecheck`、`npm test` 663 单测、`npm run build`、数据门禁 8 项全部通过；离线召回 Recall@6 96.2% 不变。E2E 本轮未跑（按约定留给静默机器）。另：把已提交的 HEAD 单独导出（不含 A 线未提交改动）复验——typecheck、lint 0 错误、658 单测通过；build 只在工作区（含 A 线未提交改动）上验证过。
- 2026-12-18 v4.42 附注（提交归属，待用户决定）：`fd19807`（C 线「hw-agent 复核裁定」）因多 AI 共用 index，**误带 A 线 22 个在制品文件**（`orchestrator.ts`、`service.ts`、`intent-llm.ts`、`narrative.ts`、会话 UI 与对应测试）。内容完整、HEAD 自洽，A 线也在这之上继续开发；未擅自拆分——拆分会让其后 4 个未推送提交的哈希一起变，需 A 线空闲时由用户决定。10 个提交全部未推送。
- 2026-12-17 v4.41：**数据溯源 + 平台世代表（C 线首块，用户授权全权接手数据层）**。① **诊断**：候选池主力 hw-agent 精选库（1181 条 supported）**零逐条出处**；实锤错值——整条幻觉（微星 MPG Z860：Intel 800 系无此芯片组；RTX 4050：只有笔记本版本）、Ryzen 9000 120W 档 PPT 被写成 TDP（9800X3D 120→162 等）、Intel 12/13 代与 Core Ultra 5 的 PL2 多处不符、8 条 RTX 20 系写成 GTX、9950X3D2 的 L3 / 发布年 / PPT 三项皆错；PPT/PL2 直接进电源规格计算。② **事实字段**：spec 补 `chipset` / `gpuChip`（可选；238/238 主板、161/161 显卡映射），进 decisionSpecs 白名单。③ **复核裁定** `data/catalog/hwagent-review.json`（隔离 2 条 + 更正 45 处，每条带 url / 摘录 / 抓取日期；原值守卫，裁定过期即导入报错）；`catalog:crosscheck-hw` 对 BuildCores 做身份 / 字段 / 枚举比对（型号数字跨厂撞车，命中须厂牌 + 插槽双匹配）；门禁 **G7**。开发库已备份后重导（`data/backups/rigmate-2026-12-17T06-54-36.db`）。④ **世代表** `src/domain/catalog/generations.ts`：46 行（10 插槽 / 21 芯片组 / 15 显卡系列），每行状态 + 官网摘录 + 抓取日期，加载即校验；**范围 = 消费级台式机**（sTR5 / LGA4677 / 专业卡 / 计算卡 / 矿卡 out_of_scope，用户 2026-12-17 定）；数据集芯片组 / 插槽 / 芯片名 100% 可解析。⑤ **接入**：排序加世代项（current +6 / prior 0 / legacy·范围外 −30），默认池不给 legacy·范围外留名额（点名不受限；全类皆此时放开），`stats.excludedByGeneration` 记账；门禁 **G8**（current 行证据超过 183 天即失败）。离线召回 Recall@6 96.2% 不变。⑥ **文档更正**：`CN_CATALOG` §3「msi.cn 新型号 404」不成立（URL 软 404 + 新模板，规格是服务端渲染的带标签行）；业务规格补产品范围与世代优先规则；PLAYBOOK §14–§15。**没做 / 待办**：msi.cn 新模板适配器（B850 / B860 / X870E / Z890 官网一手证据，并裁决主板 116 处槽数冲突——两边都有错，只能官网裁决）；5600X / 9900X3D / 9850X3D 的 PPT 官方原文待补；选件理由世代守卫 `sanitizeGenerationClaim` 已是纯函数，等 A 线 `intent-llm.ts` 在制品落地后接线；提示词本线未改（A 线正在改提示词注册表）。**验证口径**：本线文件 typecheck / eslint 通过，domain + infra + design-evals 401 单测通过，数据门禁 8 项通过；并行线在制品期间全仓单测有 1 条叙述测试失败（A 线新文件，非本线改动）。
- 2026-10-16 v4.40b：**R-BALANCE-001 上线验证 + tier 覆盖缺口定性**。均衡规则已部署进 Alpha 容器（镜像重建重启，运行时 chunk 含规则）并真实触发：2.5 万 3A 构建接受后 findings 首条即 R-BALANCE-001=unknown（picked 显卡为人工核验的火神 4080S，无 tier）——**诚实行为正确**（不猜档位）。tier 覆盖精确口径：**CPU 218/218 全有；GPU 162 缺 1（该火神，hw-agent 数据集无此同款）**；cooler/psu 类数据集本身无 tier 列（~230 条，属数据集边界非缺陷，R-BALANCE 不读这两类）。**教训**：档位补缺的宽松 token 匹配会产生严重误配（4080S 曾被匹配到 5090 的 tier 10），补缺文件已销毁未入库——此类补缺必须精确同款核对。**数据运营待办**：火神 4080S 等人工核验行的 tier 下批次查证补录（hw-agent 下一轮采集加入）。
- 2026-10-16 v4.40：**Docker 构建慢根因修复（Alpha 运维）**——镜像重建挂 75 分钟：抓到真根因 **`.worktrees/v2-product/node_modules`（598MB，codex git worktree 自带整套依赖）未被 .dockerignore 排除**，每次构建都向 daemon 传输 845-962MB 上下文（Windows Docker pipe 上 ~2 分钟起步，网络差时更久）。修复：.dockerignore 增补 `.worktrees` + `.tmp-ppt`，上下文从 962MB 降到个位数 MB。附带教训：buildx prune 清缓存后重建是全冷构建（~30min）；Docker Desktop 关闭再启动时 --restart unless-stopped 容器自动拉起但镜像不自动更新。同轮：fixture 池补 tier 字段（与真实 hwagent 档位对齐，离线评测可测均衡；默认组合档位差 <4 不引入意外 warn），556 单测全绿。
- 2026-10-16 v4.39：**配件合理性规则 + 合理性指标基线（回应 Alpha 自测反馈「配件合理性一般」）**。① **新规则 R-BALANCE-001**（`domain/rules/balance.ts`）：CPU/显卡 tier（1-10 定序权威）差 ≥4 档 → warn + **方向感知指引**（高 U 低显→游戏侧建议预算移向显卡、生产力侧明示是合理取舍不一刀切；高显低 U 同理）；差 <4 → pass；档位缺失 → unknown 不猜；含 gateFieldQuality 质量门。四态测试 5 例。② **合理性指标进选件评测**：compositionScore 加 tierGap（与规则同口径）；harness 加 `--real-catalog`（真实目录+真实价格，fixture 池无 tier）与产线同口径关思考。③ **合理性基线（真实目录 1203 条 + 关思考）**：**6/6 过守卫、无超时（19.7-30.2s）、规则与模型档位差全部 =1 档（完全均衡）、模型组合 4/6 优于规则**（4 例阻断 2→0）；历史真实方案 DB 复核：8/8 均衡（最大差 1）。结论：实测数据不支持「合理性差」的担忧，但失衡从此在核验台可见可预警。E2E 59/59 回归通过（DIY 待补充断言的构建无 GPU，新规则不适用，零改动）。顺带：eslint 忽略 .tmp-ppt（外部工具产物）、评测脚本与产线选件同口径关思考。门禁：556 单测 + lint/typecheck/build 全绿。
- 2026-10-16 v4.38：**hw-agent 数据集更新入库（用户提供新采集 output，2026-10-14 版）**——新版输出是按类目拆分的 CSV（文档1-CPU.csv 等），与导入管线的 *_full.json 格式不同。新增转换器 `scripts/convert-hwagent-csv.ts`（RFC4180 迷你解析：引号转义/BOM/竖线列表列/True-False→bool/数字化；空单元格→null；键盘鼠标显示器三类范围外跳过）→ 生成 7 个 *_full.json → dry-run 全量过 map.ts 严格校验（1181 条零错误）→ 备份后 `catalog:import-hw --db`：**inserted=458、刷新 723（id 稳定零漂移，writeCatalogMerge 整体替换 spec）**。**八类 supported 745→1203（+61%）：CPU 218/主板 240/显卡 162/内存 135/固态 125/电源 114/散热器 108/机箱 101**；中文名覆盖同步增长。gate:data 6/6；Alpha 容器已重启验证（新品 9950X3D2 API 可检索）。回应自测反馈「只能用库里配置」：池子一次扩了 61%，后续新采集可重复本转换流程（DEPLOYMENT 惯例：备份→dry-run→--db→gate→重启容器）。
- 2026-10-16 v4.37：**Alpha 第二条反馈修复：修订流程选件挂死（9 分钟）**——用户「配置一台2w的黑色海景房」→ 追问用途 → 补充后卡死。复盘：**M6 只把创建流程选件切了关思考，修订/补充流程的 selectCatalogCandidatesWithLlm 漏改**，仍开思考；且该次 fetch abort（70s）未生效，进程 CPU 0.02% 纯等待 9 分钟+。修复双保险：① 修订选件对齐关思考（M6 漏改路径）；② **全部五类 LLM 调用加硬看门狗** withLlmDeadline（不依赖 fetch abort，deadline=超时+5s，到点即按通道回退规则/保留原件；含迟到失败吞咽防 unhandled rejection）。镜像重建重启后端到端复现用户路径：同输入 **31s 出 v1**（7950X3D+4080S 火神+B650E 太极+海韵 850+联力 O11——2W 档合理组合，兼容 ok）。同轮回答用户两条反馈：库外挑选=信任架构设计（压力阀=目录批次扩充+advice 库外提示+待审核队列）；合理性待用户具体点名（本轮复现组合合理）。547 单测全绿。
- 2026-10-16 v4.36：**Alpha 首个用户反馈修复（自测模式当天）**——用户输入「2」：① 同步路径 400 返回英文 Zod issues JSON；② **async 路径（首页实际走法）请求永远挂起**（ZodError 在 onStarted 之前抛出、started promise 永不 resolve）。修复：started 失败穿透（reject 传导，挂起类 bug 防回归测试钉死）、校验失败改友好中文（「目标描述太短了……比如『预算 8000，办公和网课用』」）、首页 <3 字即时提示不发请求。3 条路由层测试（design-api-route.test），547 单测全绿；镜像重建 + 容器已重启，线上验证 async 输入 1s 内返回友好提示。
- 2026-10-16 v4.35：**内部 Alpha 准备完成（本窗口，launch-readiness Phase 6 前置，计划 `docs/superpowers/plans/2026-10-15-alpha-readiness.md`）**。① **备份/恢复脚本化 + 演练实测**：`npm run db:backup`（WAL checkpoint → 时间戳拷贝）+ `npm run db:restore-verify -- <文件>`（还原到临时路径断言 schema 版本 + 五张关键表行数）——**真实库 18.6MB 演练通过（v14，44 请求/43 方案/725 事件/27182 产品/18 构建）**。② **Docker 实测通过（M33 遗留清零）**：本机 Docker Desktop 已装，`rigmate:alpha` 镜像构建成功（重负载机约 30min）；全新卷运行**自动迁移 v1→v14、首页 200、目录 JSON 回退正常、404 语义正确**，实测记录写回 Dockerfile 头注释，部署步骤入 DEPLOYMENT.md §5。③ **发布说明落档**：`docs/DEPLOYMENT.md`——环境变量清单（LLM key 总开关语义）、数据库四件套（初始化/迁移/备份/恢复）、**日志脱敏边界成文**（服务端 console 仅 2 处面向操作者；用户可见错误无密钥有测试钉死；agent_event_log 存原文是功能所需 + /diagnostics 属管理员入口；无第三方采集）、故障降级表（五类调用全规则兜底）、Docker 步骤、Alpha 检查清单。门禁：544 单测 + lint/typecheck/build 全绿（lint warning 6→4）。**Alpha 剩余人工项**：用户知情说明、反馈渠道约定、离机备份（DEPLOYMENT.md §6 清单）。
- 2026-10-15 v4.34：**Phase 5 观测面板 + 换件 A/B + 规则降级增强（本窗口，launch-readiness Phase 5 首块，计划 `docs/superpowers/plans/2026-10-15-observability-phase5.md`）**。① **run 指标聚合器**（`application/agent/run-metrics.ts`，纯函数）：从已落库富事件按 run 分组出 totalMs / 每工具 calls+时长+错误 / fallbackCount / anomalyCount / 选件·修订·建议分项 / answer·revision_merged 计数 + percentile 插值——诊断口径的唯一事实源。② **诊断 API + 管理页**：GET /api/diagnostics（最近 20 会话 × run 指标 + 聚合 P50/P95/回退率）与只读页 `/diagnostics`（聚合卡 + 会话×运行明细，风格对齐 /hardware），场景入口加「运行诊断」。③ **规则降级四缺口全修**（M5 评测驱动）：中文数字「两万」、「2 万 5」尾数、「大概/左右/以内」填充词、已有件后置语序（"机箱保留用旧的"）+ 顺手补 AI 绘图/直播用途词表——**规则降级基线从 预算 80%/F1 95.6%/追问 90% 提升到 93.3%/97.1%/96.7%，与 LLM 路径基本持平**。④ **换件 A/B**（`evals:swap`，构造 4070S+鑫铜650 供电冲突）：思考开 96s 超时失败、**关思考 4.2s 正确提案且冲突 1→0 消除**——换件通道全阶关思考。**至此五类模型调用全部按数据关思考**（全部通道均保留规则兜底），无 LLM 时主流程完全可用。门禁：544 单测 + lint/typecheck/build 全绿。**Phase 5 余量**：feature flag 灰度（等 Alpha 反馈）、成本指标（等支持 usage 的端点）、claim 支持率离线评测。
- 2026-10-15 v4.33：**M6 前端信任层 + 选件思考 A/B 收口（本窗口，blueprint M6）**。① **结构化回答卡**：rig 新事件 `answer`（summary 按行 + actions 分离，内容全来自方案事实）——问依据的回答在会话时间线渲染为独立卡片（装机助手 label + 分段正文 + 「接下来可以」动作区），不再混在追问警示黄里、不污染 question 状态（needs-input 横幅不误触发）；390px 截图验证通过；顺手修 unknown 条目双句号。② **选件思考 A/B**（evals:live 加 `--thinking-disabled` 对照，各 6 例）：**关思考 6/6 过守卫、延迟 6.7-21s、模型更优 2；开思考 4/6（2×70s 超时）、延迟 24-50s、模型更优 0**——选件思考确认无稳定增益，**产线选件阶梯全阶关思考**（换件通道保留原阶梯，待独立评测）。至此**全系统五类模型调用中四类（意图/选件/换件首试/建议）已按数据关思考，思考模式仅剩换件重试**。门禁：533 单测 + lint/typecheck/build 全绿。
- 2026-10-15 v4.32：**M5 真实样本与成本调优——三张真实模型基线建立（本窗口，launch-readiness Phase 2 / blueprint M5，计划 `docs/superpowers/plans/2026-10-15-evals-baseline-m5.md`）**。① **token 用量透传**（llm client）：GLM 响应 usage → LlmJsonResult.usage（防御解析，缺失不猜）；实测 GLM 编码端点**不返回 usage**——成本暂以延迟+调用次数计，管道就绪待兼容端点。② **意图理解评测** `evals:intent`（30 条进版本库）：**规则路径 预算 80% / F1 95.6% / 追问 90%；真实模型 预算 96.7% / F1 95.4%（关思考 97.1%）/ 追问 100%**。**评测驱动三个真修复**：(a) `parseBudgetCents` 歧义守卫——「预算 1.5」曾静默错判成 ¥1.5（修订通道有 ≥1000 守卫、创建通道没有）；(b) **意图通道关思考**：质量持平 + F1 反升 + 延迟 5.7s→1.9s（3 倍），产线已切 thinking disabled（blueprint「只保留有稳定增益的策略」）；(c) 规则降级路径四个已知缺口记录在案：中文数字「两万」、「2 万 5」尾数、「大概/左右」修饰词断开、已有件后置语序——LLM 路径全兜住，修规则属增强。③ **修订保持评测** `evals:revision`（10 条）：**模型原始漂移率 3.8%（守卫全拦）、守卫后字段保持率 100%、触达正确率 100%**（初跑 70% 暴露触达词表缺口——安静/小巧不在 constraints/appearance 模式——已补）。④ **选件组合**（evals:live 复跑）：6 用例 4 可比较全过守卫，**2 例 70s 思考超时**（33%）——证实选件是唯一值得思考的调用，且产线压缩池+关思考阶梯是必要的；候选优化方向（归 Phase 5）：选件默认关思考或降思考预算。样本总量 81/100（§9.1），余量随 Beta 补。门禁：532 单测 + lint/typecheck/build 全绿。
- 2026-10-15 v4.31：**M4 回答与建议层（本窗口，launch-readiness Phase 2 / blueprint M4，计划 `docs/superpowers/plans/2026-10-15-answer-layer-m4.md`）**。① **AnswerDraft 契约**（contracts/design.ts，strict：summary/actions/questions/claimIds/adviceIds）+ **确定性解释通道**（`domain/design/explain.ts`）：问依据的回答只组装方案里已存在的事实（rationale/质量状态/价格口径/兼容结论/未知项），渲染器出中文文案、模型零参与——"回答不能新增数字或型号"的最强实现；问句定位不到方案内类别回落 M3 指引。② **接 M3 问句路由**：「为什么选这个显卡」→ question 事件给真实解释。③ **库外产品提示队列入口**（蓝图 §7.3）：`src/ui/session/advice-queue.ts` 纯函数组 payload（new_product 类型 + 方案来源标记）+ `experience-advice.tsx` 转客户端组件加「加入待审核队列」按钮（成功→已进队列、失败就地报错）；只写 pending_catalog_queue，不自动建产品、不影响接受路径。**真实验证（GLM）**：「为什么选这个显卡？」→ 回答「【显卡】七彩虹 iGame RTX 4080 SUPER 火神 OC：唯一 verified 且无缺失字段的显卡候选…（暂无价格 · 已核验目录）」，版本不动；本轮模型未产库外提示，队列 API 由既有单测覆盖。门禁：527 单测 + lint/typecheck/build 全绿。**边界**：AnswerDraft 首版全确定性渲染（LLM 参与版待 Phase 5 延迟/成本基线决定）；claims 跨轮持久化待观测需求。
- 2026-10-15 v4.30：**M3 模型路由与 Prompt Registry（本窗口，launch-readiness Phase 2 / blueprint M3，计划 `docs/superpowers/plans/2026-10-15-model-routing-m3.md`）**。① **Registry 完整化**：intent-v1/revision-v1 入册（原文从 intent-llm.ts 平移一字不改），五类模型调用全部版本化；修订运行的 run_started.promptVersion 改标 revision（此前错标 selection）；同源测试防"注册表与实际提示词两处漂移"。② **型号变体消歧**：`MODEL_VARIANT_TOKENS` 词表（ti/super/xt/xtx/ks/kf/pro/max/ultra）——alias 命中点尾部紧跟变体词即拒绝（5090 Ti≠5090、4070 SUPER≠4070）；错字尾部（4070suer）与规格后缀（32G）不受影响；**evals 空结果准确率 66.7% → 83.3%**（9800X4D 数字尾巴仍为已知限制）。③ **修订快速路由**（`domain/design/revision-route.ts`，blueprint §2/§8.1）：确定性分类器先走——预算/已有件指令直接规则路径（不调模型、不发 revise_intent 事件）、说明类问句（为什么/依据）不重新生成方案并指引依据位置、其余才进 LLM；**真实验证：「预算压到 8 千」事件流只有 revision_merged 无 revise_intent；「为什么选这个显卡？」0 秒响应且版本不进**。④ **schema 越权守卫补强**：选件/换件输出的内层 item schema 补 `.strict()`（此前只封了外层，priceCents 类越权键会被静默剥离）；新增注入测试——候选名带"忽略以上指令"只是普通文本，守卫只认候选池 ID。门禁：520 单测 + lint/typecheck/build 全绿。**明确不做**：compatibility_explain 通道归 M4（AnswerDraft）；追问影响分形式化等 Beta 真实数据；完整六类任务路由随 M4 评估。
- 2026-10-15 v4.29：**M2 召回上下文与动态候选池（本窗口，launch-readiness Phase 2 / blueprint M2，计划 `docs/superpowers/plans/2026-10-15-recall-context-m2.md`）**——候选召回「少而完整、可解释、可测量」。① **型号规范化**（`domain/catalog/normalize.ts`）：大小写/全角/空格连字符归一 + 括号注记剥离（「（参考规格）」脏尾巴）；`modelPhrases` 抽字母数字 run（中文天然成边界——修复「cpu 就用 9800X3D」整段粘连致点名失配的真 bug）。② **分桶召回**（`buildCategoryCandidates`）：exact（run 与型号/别名/中文名全等或为前缀子串）→ alias（别名/中文名包含于查询）→ ranked（规则排序补满）→ diversity（不同 tier 补 ≤2）；动态 K：点名型号扩 20、默认 6；每类 stats 账目（considered/pooled/rejectedByQuality/rejectedByNameLength）。③ **decisionSpecs 白名单**（`domain/catalog/decision-specs.ts`）：每类只透规则消费字段 + tier，三处模型提示词（选件/换件/建议）从裸 spec 切白名单。④ **接线**：searchCatalog 工具/编排器/创建与修订路径全换分桶召回；检索事件带「点名型号 N 条，档位补召回 M 条」摘要；空结果追问附最小动作（放宽预算/进 DIY/补证据）。⑤ **离线召回评测**：`npm run evals:recall`（32 条固定样本进版本库 `data/evals/recall-cases.json`，脚本 `scripts/run-recall-evals.ts`）。**基线（真实目录 27182 条）：Recall@6 = Recall@20 = 96.2%，MRR 0.962，空结果准确率 66.7%**——修复前 73.1%/0.657。⑥ **真实验证**：「预算 1 万，cpu 就用 9800X3D」→ cpu 选件=锐龙7 9800X3D（修复前误选 7950X），检索事件「命中 22 候选，点名型号 1 条」。门禁：506 单测 + lint/typecheck/build 全绿；B 线文件零改动（search.ts 等共享文件未动）。
- 2026-10-14 v4.28：**M1 任务和会话契约（本窗口，launch-readiness Phase 2 / blueprint M1，计划 `docs/superpowers/plans/2026-10-14-agent-context-contract-m1.md`）**——连续多轮修改不再丢字段。① **ConversationContext 契约**（`domain/design/conversation-context.ts`，strict schema）：turn/intent/confirmedFields/pendingQuestion/latestProposal{id,version,selectedIds}/latestTradeoffs/latestFindings（compatibility+逐条 unknown）/recentUserMessages(≤2)——模型只收结构化摘要+最近两轮语境，完整历史留在事件日志。② **修订合并守卫**（`domain/design/revision-merge.ts`）：模型每轮返回完整意图，服务端只接受「指令明确触及的字段」变化；字段来源优先级 = 当前轮用户显式（预算有确定性解析，永远压过模型）> 模型解析（仅触及字段）> before 值；漂移整体拒绝不做部分合并。③ **接线 + 审计**：reviseDesign LLM/规则两条路径都过守卫；rig 事件新增 `revision_merged`（instruction/beforeIntent/modelIntent/mergedIntent/changedFields/rejectedFields）逐轮落 agent_event_log，前端 reducer 对未知类型天然忽略（UI/E2E 零改动）；`reviseIntentWithLlm` 接受可选 context（最近消息+上版取舍进提示词）。④ **真实验证（GLM 三轮）**：创建（1.5 万/游戏+剪辑/静音）→ 修订①预算压 1.2 万 → 修订②"我已有机箱，外观要白色海景房"——预算跨轮保留 1.2M ✓、用途不丢 ✓、外观累积 ✓、已有件写入 ✓，两轮 revision_merged 落库。mock 测试证明漂移拦截：模型清空预算/删"游戏"/清约束全部被拒并还原。门禁：486 单测 + lint/typecheck/build 全绿。**余 M1 后续**：追问影响分与追问码；revision 提示词入 registry 版本化（归 M3）；下一块 = M2 规范化召回/分桶/动态 K/decisionSpecs 白名单。
- 2026-10-14 v4.27：**混合建议层 advice lane（本窗口，按 codex 计划 `docs/superpowers/plans/2026-10-14-hybrid-llm-advice.md` Task 1-5 执行）**——LLM 可以发挥，但建议永不触碰正式方案。① **契约+持久化**（Task 1）：`experienceAdviceItemSchema`（strict：经验建议禁带 productName、库外产品提示必须 productName+requiresVerification=true、价格/规格等越权字段一律拒绝）；`designProposalSchema.experienceAdvice` default []；**v14 迁移** `design_proposals.experience_advice NOT NULL DEFAULT '[]'`（真实库已升 v14，迁移前备份 `data/rigmate.backup-20261014-151329.db`；门禁 G1=v14 通过）。② **advice 通道**（Task 2）：`advice-v1` prompt（registry 第三类）+ `advice-llm.generateExperienceAdvice`——候选每类 ≤4 条只透名称/质量状态、输出复用 contracts schema（≤4 条）、**强制关思考**。③ **接线**（Task 3）：service 创建/修订在方案生成+兼容检查完成后调用 advice，失败只发 `generate_advice` error 事件、advice 置空，正式路径零感知；orchestrator 结果新增 `pool` 仅供 advice 取用；建议只允许整体附加 `proposal.experienceAdvice`，禁止映射 items/价格/兼容/接受路径。④ **UI**（Task 4）：`ExperienceAdviceSection`（`src/ui/session/experience-advice.tsx`）挂会话方案卡与完整工作台各一处——「经验建议」「待验证产品」独立标签 + 「不会参与当前兼容检查，也不计入价格合计」说明，空建议不渲染。⑤ **真实验证**（GLM glm-5.3-flash 实测）：正式 8 件全带 catalogId、advice 4 条全合法（无一含价格/精确规格）；**踩坑**：默认思考策略下 GLM 把 1000 token 输出预算烧在思考上→空补全重试 82s 失败，advice 通道改为强制 `thinking: "disabled"` 后 11.4s 成功——非阻塞通道必须关思考，已加测试钉死。门禁：471 单测 + lint/typecheck/build 全绿 + gate:data 6/6；E2E 未跑（验证后已清 3000 端口 dev server）；B 线文件零改动。
- 2026-10-12 v4.26：**批次七：25-26 主板补池（本窗口，next-phase Task E 延续）**——主板是八类唯一明显短板（池内仅 6 条；BuildCores 上游 m2_slots 按尺寸展开不可映射，致 25-26 新板全部缺 m2Slots 卡 partial 进不了池，全库 608 条主板只差这一个字段、286 条差 m2Slots+sataPorts）。本批选 13 块主流在售板全走 S1 官方一手入链：华硕 4（TUF B850-PLUS WIFI=3 M.2 / ROG STRIX B850-F=4 / TUF Z890-PLUS=4 / ROG STRIX Z890-A=5，官网 techspec 与 rog spec 页直抓）、技嘉 2（B850M 小雕 AORUS ELITE WIFI6E=2；战鹰 B850M FORCE WIFI6E 补 ramSlots=2/pcieX16Slots=1，官网规格接口+官方手册双源）、微星 3（B850 TOMAHAWK=3 / B850M MORTAR=3 / X870E TOMAHAWK MAX=4，官方 datasheet PDF storage-asset.msi.com）、华擎 3（B850 钢铁传奇=4 / X870 幻影诺瓦=5 / Z890 巨浪=5，官方手册 PDF download.asrock.com）；其余必填字段按 promote-minimal-pool 同款语义从导入规格快照补链（BuildCores=S3/人工=S4，永不 verified）。小雕 ATX（B850 A ELITE WF7）的 sataPorts/pcieX16Slots 批次四已录且用户 xyy 10-08 已盖章 verified，本批只补 socket/ramType/formFactor 链。13 块全部发布 supported，主板池 6→19，质量门内 3126 条；顺手关闭批次二遗留队列（战鹰 ramSlots/pcieX16Slots，pq-85364f18）。**防幻觉纪律**：13 块中 12 块数值由主窗口对照原文亲核（官方 PDF 本地重读逐行提取 / 官网页面复抓），并排除三处聚合站错误数据（Amazon 营销文案称 TUF B850-PLUS 4×M.2、聚合站把 Z890-A 的 5×M.2 错标到 TUF Z890-PLUS、ZOL 把 ICE 版混作 WIFI6E 版）；Key E 无线插座一律不计入 m2Slots，x16 长度 x4/x1 电气不计入 pcieX16Slots。**新踩坑（记入批次脚本纪律）**：发布守卫不能用 computeProductFieldStatuses 纯重算值——证据补齐后它即报 supported，会误跳过 publishProduct 的 spec 回写（第一遍跑完 13 块全"已是 supported 跳过发布"、spec 仍缺新值）；必须看持久化 quality_status 列。308 单测 + gate:data 6/6 全绿（零 src 变更，E2E/build 按数据批次惯例未重跑）；`scripts/verify-batch-7-mb-2526.ts` 可审计重放、幂等（同字段已有证据/同 URL 已有来源即跳过），后续批次扩 BATCH 数组即可继续补 300+ 缺字段的现代主板。
- 2026-10-10 v4.25：**价格证据路线收敛 + 批量粘贴录入（本窗口收尾）**——京东联盟全矩阵实测完毕（新应用 OAuth token 换取成功）：goods.query 403、promotiongoodsinfo 67/403（含正式 token）、bigfield 440、selling 停用、rank 参数错误（合法键=`RankGoodsReq`，rankId 1-40 均空）、material/jingfen/category 可用但需频道 ID。结论：个人媒体资质下价格直查通道全部被权限挡住，解锁需用户提交 groupApply 推广模式申请（导购类）。价格转入人工采集：证据页新增批量粘贴录入面板（`src/ui/evidence-bulk.ts` 解析器：每行“[类别词] 型号 价格”，类别词可省略）+ 台账 unreviewed 行“复核通过”按钮（PATCH verified）。**价格方针已与用户对齐：先专注产品/系统开发，价格人工附录或未来有资质后走 JD 管道（代码就绪）；LLM 参考价只能做 experience_advice 建议层，不得写入方案价格字段。**308 单测 + 55 E2E + build 全绿。

- 2026-10-10 v4.24：**京东联盟价格采集管道接入（本窗口，用户提供 JOS SDK）**——用户注册京东联盟被拒（无订单量）但拿到了 JOS Python SDK；审计后确认其中 `jd.union.open.goods.query`（关键词/sku/价格区间查询，响应含 priceInfo）正是价格证据需要的“渠道+口径+价格+时间”数据源；“无订单量”限制的是订单/结算类 API，商品查询类通常应用审核通过即可调。落地：① `src/infra/jd/client.ts` TS 版 JOS 网关客户端（签名协议：参数排序 + secret 包裹 MD5 大写；响应节点名 = 方法名点换下划线 + _responce）；② price sourceType 新增 `platform_api`（机器采集未经人工，入账即 unreviewed，人工审核 verified 后才进方案预算区间——Task C 纪律闭环）；③ `scripts/fetch-jd-prices.ts` + `npm run prices:fetch-jd`（dry-run 默认，--live 需 JOS_APP_KEY/JOS_APP_SECRET 环境变量，key 不落盘）；④ JOS 签名协议单测 3 例。308 单测 + build 全绿。**待用户提供 appKey/secret 后 --live 实测权限（商品查询类预计可用）。**

- 2026-10-10 v4.23：**上游 25-26 代际刷新 + 指定代际必收（本窗口，响应“数据太薄弱”）**——① 重新导入上游最新 buildcores-open-db（commit 50059f5e，昨日更新；本地旧库 9-21 版本），新增 46 条 25-26 产品（9950X3D/Ultra 285K/RTX 50 系/RX 9000 系/Z890/B850/X870，含国行技嘉 B850 小雕）；② promote-minimal-pool 升级：最新入库优先排序 + `--must-include` 指定代际必收（关键词命中不受配额，每词上限 40）；③ 质量门内 3113 条 supported（八类覆盖，9950X3D×2/RTX 5090×49/RX 9070 XT×47 确定性在池）；④ 诚实短板记录：Z890/X870 主板缺 m2Slots/sataPorts 字段无法入池（需人工查证，不自动编造）；三方 API 调研结论：规格数据继续用 BuildCores 许可管道（上游活跃），中国价格接入首选京东联盟开放平台（需用户注册资质），不做违 ToS 爬虫。305 单测 + 55 E2E + gate:data + build 全绿。

- 2026-10-10 v4.22：**最小候选池补齐 + 换件有限迭代（本窗口，响应用户“数据有很大问题”反馈）**——① 数据补齐：`scripts/promote-minimal-pool.ts` 把导入规格本身的出处走成证据链（BuildCores=S3/ODC-By、种子/人工=S4，未人工复核→supported，永不 verified），426+420 条入链发布，八类全覆盖 846 条 supported；发现并修复两个数据/代码缺陷：⒠ 62 条目录名称超 160 字符使方案生成 zod 崩潜被 TOOL_UNAVAILABLE 吞掉（候选池现排除超长名称，catch 带入原因但不入审计事件）；⒡ 兼容工具重新编号条目导致 findings.itemIds 与类别映射断链（工具保留调用方 id）；③ 候选集扩容每类 12；④ 换件有限迭代：swap-v1 提示词 + `proposeSwapWithLlm`（空选择=诚实无更优，池外 ID/越权拒绝），编排器遍历被点名类别（修双侧冲突只取首类别的缺陷），最多 2 轮、只采纳减少阻断/警告的换件，否则保留原组合；同相位过程事件改用 `run-state.log`（不再冒充相位推进）；⑤ `npm run evals:live -- --live` 真实模型评测脚本（默认离线、key 不落盘，同一 CandidateSet 对比阻断数/超预算）。验收：gate:data 6/6（真实库）+ 305 单测 + 55 E2E + build 全绿；真实库生成方案恢复为 8 件 supported_catalog（无价格证据时仍诚实无价）。

- 2026-10-10 v4.21：**Runtime 收口（本窗口）**——Runtime 现在通过封闭只读工具注册表执行 `searchCatalog`、`searchEvidence` 和 `runCompatibilityCheck`，工具调用写入真实事件；字段质量上下文和模型理由传入 proposal，兼容工具复核携带 `fieldQuality`，避免规则复核绕过质量门；工具失败阻止回答并记录 anomaly；真实开发库迁移到 schema v11，`gate:data` 6/6 通过。测试基线 302 单测 + 55 E2E；下一步是真实模型增益评测、最小推荐池补齐和多方案方向编排。
- 2026-10-09 v4.20：**Phase 5 Agent Runtime 与 Claim Ledger（本窗口）**——① `contracts/agent.ts` 七类主张契约（精确事实必须带 sourceIds）；② `domain/agent/claims.ts` append-only 账本；③ `application/agent/run-state.ts` 状态机（received→screened→understanding→retrieved→composed→validated→answered，异常走 anomaly 事件，事件携带 attemptId/promptVersion/model/retrievalIds/toolCalls/fallback/errorCode）；④ `context.ts` 事实保留压缩（只裁解释文本）；⑤ `fallback.ts` 截止回退器；⑥ `tools/{catalog,evidence,compatibility}-tools.ts + registry.ts` 类型级封闭只读三工具；⑦ `validator.ts` 方案 grounding 验证（catalog_fact/每项、price_fact/有证据价、rule_result/每发现；price 缺源自动降级 unknown，catalog 缺源阻塞回答）；⑧ `orchestrator.ts` 串起全流程，`design/service.ts` 作为兼容 adapter 接入（UX 文案与 DesignResult 不变，reviseDesign 暂保留原路径）。测试 +12：orchestrator 6（相位顺序/审计字段/模型回退/池空/候选不足/截止跳过）+ claims/validator 6。300 单测 + 55 E2E + build 全绿。

- 2026-10-09 v4.19：**产品内核与 Agent Runtime 重制 v2（Phase 0–4+6+7，本窗口）**——① 事实候选管道：`domain/catalog/ranking.ts`（质量硬过滤 + 可解释线性排序 + 每类前 8 候选池），`loadSourcedCatalog` 回退路径一律 partial；② 价格事实管道：`application/design/price-context.ts`（verified + 地区 + canonicalId 绑定），方案价格无证据即 null/unknown；③ 方案质量回溯：`supported_catalog` 来源级别、ProposalItem 携带 qualityStatus/fieldQuality/evidenceSourceIds（迁移 v11：proposal_items.quality_json + build_items.field_quality/evidence_source_ids），接受时下传使 gateFieldQuality 真正生效；④ 受约束选件：候选摘要-only 输入 + strict schema + validateSelectionOutput 守卫，回退同一 CandidateSet 规则排序；prompts/registry（selection-v1，promptVersion 可审计）；⑤ Phase 0 spike：审查 Pi（earendil-works/pi，MIT，agent 核心仅依赖 pi-ai+typebox，pi-ai 拖 4 厂商 SDK）→ 决策自研薄运行时（runtime-types/tool-contracts 封闭只读三工具 + 四硬门 spike 通过）；⑥ Phase 6：evals harness（9 固定案例）+ adversarial（注入/泄密/未授权工具）+ grounding（主张全回溯）+ measureSelectionGain 增益可量化 + 评审文档 docs/design/product-core-recovery-review.md；⑦ Phase 7：fixture 池（fixture.ts）+ `gate:data:fixture`（含“空库不得判已发布”反向断言）+ reset-e2e 种子化 + README 部署边界。**迁移 v11 首次运行自动应用；生产库生成方案将出现“候选不足”诚实结果（2 verified 现实）。** 288 单测 + 55 E2E + gate:fixture + build 全绿。

- 2026-10-08 v4.18：**决策台布局收口（本窗口，独立提交 `fix: close decision bench layout gaps`）**——修三个实际 UX 问题：① 方案页八类装配轨道被 340px 右栏截断（1440 只见 CPU+部分主板）→ 轨道移入主内容区，`AssemblyRail` 增加 `layout="grid"` 变体（桌面 4×2 / 窄屏 2×4，八类同屏可见，槽位四要素保留），首页横向轨道加"← 横向滑动查看全部八类 →"提示与细滚动条；② 1024px 核验台被排到全部主内容之后 → 核验台双挂载（≥1200 右栏 / <1200 内联到配置清单之后、决策动作之前，处理记录仍折叠），VerificationDesk/AgentProgressCard 去 id 改 aria-label 防重复 ID；③ /projects 与报告页旧结构 → 方案库换 WorkspaceHeader + 状态徽章化 + 「创建项目并运行检查」升主动作，报告页屏上加页头（检查报告 + 冲突/待确认/就绪徽章）+ 打印按钮升主动作，打印版式本体未动、打印 CSS 补隐藏全局壳（修复侧栏被打印的旧问题）。E2E +2（1024 核验台几何位置断言、projects/报告品牌一致断言）共 55 条；三档视口新增"8 槽位边界不越出视口"几何断言。修复过程踩坑已记 §0：页头 meta nowrap 致 390px 溢出（已放开换行）、双挂载测试需 filter visible。247 单测 + 55 E2E + lint + typecheck + build 全绿；截图 7 张（真实 API 数据）确认八类部件不再截断。

- 2026-10-08 v4.17：**装机决策台 UI 重置（UI-R1，本窗口）**——按 codex 规划 `docs/superpowers/plans/2026-10-08-rigmate-decision-bench-ui.md` 七任务执行，每任务独立提交：① 视图契约与 token（`AssemblySlot`/`BudgetRulerView`/`VerificationDeskItem` + 石墨/铝灰/蓝灰/轨道线/标尺线 token，旧 `--rm-*` 别名保留）；② 三个纯展示组件 + 14 例映射单测；③ 导航收缩为三主入口 + 场景入口、顶栏砍掉修订输入（移内容区）、品牌副标题改"装机决策台"；④ 首页装配台叙事（八类空槽位 → 目标输入 → 预算标尺 + 三项真实能力，删"RigMate 怎么工作"大卡）；⑤ 方案页核验台主叙事（预算标尺进首屏、清单加核验列与真实 sourceLevel 文案、右栏四阶段轨道 + 核验台 + 折叠处理记录、同屏单橙主动作）；⑥ 辅助页统一（DIY 页头、证据页审核徽章 + 主按钮）；⑦ 三档视口（1440/1024/390）三件套断言 + 键盘 Tab 路径 + reduced-motion + 截图验收（6 张，真实 API 数据）。诚实红线保持：待确认/资料不足/冲突不升格为通过，价格标"经验估算"。视觉修复 4 处（预算线标签裁切、待确认徽章截断、1024 顶栏挤压、空库最近方案消失）。247 单测 + 53 E2E + lint + typecheck + build 全绿。

- 2026-10-08 v4.16：**首批 verified 产品诞生（用户完成全量人工复核）**——用户在审核台以署名 xyy 盖章全部 45 条字段证据（质量事件留痕 45 次，待复核归零）。流程补全两处：① 盖章后需重新发布才落产品级状态（审核台 verify_evidence 不自动 publish——待办：考虑盖章后自动触发）；② **批次四 supersedesId 透传缺失回填**（当时代码补丁晚于脚本执行，9 条 S1 取代 S2/S3 的取代链没写上，新旧证据并存被判"已裁定冲突"封顶 supported），按 (产品,字段) 维度补链后重新发布：**酷里奥 A60 与 七彩虹火神 4080 SUPER 成为系统前两个 verified 产品**（火神四必填字段全部 S1 已核验）。GRE/冰猎鹰仍 partial（tdpWatts 等必填字段暂无证据，诚实状态）。**下一块：M37 受约束的模型选件**（用户已确认方向讨论：LLM 在已核验候选内挑选+解释，不发明事实）。

- 2026-09-29 v4.15：**修复 dev 环境页面"能开但没数据"（Next 16 allowedDevOrigins）**——用户报告 /review 打开只有空壳。排查链：接口 200 返回 45 条 → 页面显示"全部处理完毕"（空态）→ 浏览器实测 DOM 无任何 `__react` 标记 = **React 从未水合**；清 .next 缓存、换 Webpack dev、加 --no-proxy-server 都无效；最后在 Webpack 日志抓到决定性一行：`⚠ Blocked cross-origin request to Next.js dev resource /_next/hmr from "127.0.0.1"`——**Next 16 默认把 127.0.0.1 当跨域来源，阻断 dev 资源，客户端 JS 不执行**，服务端渲染的静态壳照样返回 200，所以现象极像"后端没数据"。修复：next.config.ts 增 `allowedDevOrigins: ["127.0.0.1", "localhost"]`。修复后 /review 水合成功（14 张分组表）、/evidence 同步恢复。**教训写入§0**：本机开发若用 127.0.0.1 打开页面，必须有这条配置；E2E（127.0.0.1:3100）同样依赖它。233 单测 + 42 E2E + lint + typecheck 全绿。
- 2026-09-29 v4.14：**审核台页面上线（/review）+ 复核清单 v2**——新增 `src/app/review/page.tsx`：按产品分组列出全部待人工复核字段证据（字段/值/摘录/来源链接），复核人署名存 localStorage，逐条「盖章通过」（POST verify_evidence，联动来源转 verified）与「驳回」（review_source rejected，需确认）；列表来自 GET /api/catalog/review 无参模式（新增 listPendingReviewItems 连表查询，verified_at 为空）。入口：硬件中心「数据质量」面板「去审核台复核 →」（不动六区导航——避免与 UI 窗口 navigation.spec 冲突，导航集成后补）。E2E review-desk.spec（空态+署名输入断言）；踩坑：React 19 react-hooks/set-state-in-effect 禁止 effect 内同步 setState（localStorage 读取挪进 loadList 异步函数内解决）。复核清单 v2 刷新（45 条：A 官网一手 30 / B ZOL 4 / C 聚合 11）。233 单测 + 42 E2E + lint + build + gate 全绿。**待办移交**：用户在审核台盖章 45 条 → A60/火神 升 verified。
- 2026-09-29 v4.13：**批次六：机械大师 FX850 官方核查（用户截图）**——用户提供官网产品页截图：FX850 官方**不公布供电接口数量**（仅 850W/80PLUS金牌/ATX12V V3.1/全日系电容/风扇）。额定 850W 录入 S1 一手确认；pcie8pin/twelveVhpwr 无官方来源保持 **unknown**（规则遇该电源输出"资料不足"是诚实行为，红线禁止按 ATX3.1 推断接口），队列项写明终点结论：除非实物接口照片或说明书，否则不填。同页 MX850G 白金/CXD650 银牌不在收录范围未录。**产品语义确认：部分品牌根本不公布接口——系统的答案就是 unknown+建议用户查实物，而不是猜。**232 单测 + gate 6/6 全绿。
- 2026-09-29 v4.12：**批次五：4 厂商官网直读侦察（用户再供 4 入口）**——**战果：骨伽 VTE X2 750 录入（S1）**：全球官网 Specifications 接口表逐型号列明 VTE X2 750 = PCI-E 8(6+2)pin × 4，接口枚举五类（Main/CPU/Peripherals/S-ATA/PCI-E）**无 16pin 列 → twelveVhpwr=0**，发布落库；该条目从"部分连接器数据不录"转为一手齐全。**三家官网核查后维持队列（备注已写入）**：航嘉 K850/WD750Evo 官网规格表无接口数量行（仅"ATX3.1 原生 PCIe5.1 接口"声明，红线不采用；页内型号 HK950-56PP vs 标题 K850 并存）；鑫谷官网**无"无界PRO"命名**（在售 无界M750Pro/M850Pro/P850W Pro，产品页无接口文本），样本名对应关系需用户购机凭证确认；机械大师 FX850 官网可达但规格为图片且页面不稳定。**踩坑**：批次脚本不幂等连跑两遍造成 VTE 证据重复（同值无害但脏），已清理重复 source+2 证据行并教训记录：批处理脚本应先查后写。官网规格表三种形态：文本表（骨伽全球站✓）/图片表（航嘉、鑫谷、机械大师✗ 需说明书 PDF 或用户截图）。队列 open 12→11。232 单测 + gate 6/6 全绿。
- 2026-09-29 v4.11：**批次四：官网一手证据 + 证据更正机制（用户协助渠道突破）**——用户提供 3 个官网链接 + FV160 官方规格图，发现 gigabyte.cn/colorful.cn 可访问（.com 的 403 不适用于 .cn）；WebFetch 只能拿到页面壳（规格表 JS 动态加载），改用**浏览器自动化直读渲染后规格表**（ZCode 内置浏览器，七彩虹需点击"规格参数"选项卡，role 定位超时后走 dom_cua 节点路径）。录入 5 产品 15 条 **S1 官网一手证据**（supersedesId 取代批次一 S3 聚合证据）：GRE **288mm**（精确值取代约 287）+ **twelveVhpwr 更正 1→0**（官网接口表仅 8pin×2，此前聚合一手错了）、火神 **337mm**（官网 336.9 舍入，取代 TechPowerUp 336）+ TDP 320W 官网确认、冰猎鹰 290/16pin 一手确认、B850 小雕官网全齐（4×DIMM/3×M.2/4×SATA/x16×1，x4 电气槽不计入）、FV160 **限高 167mm**（官方规格图，补上队列最后缺口）+ 380 复核。**新增 `correctProductFromEvidence` 审核操作**：publish 只补缺，已有值与更高等级证据不一致时由本操作显式更正（before/after 全留痕，eventType=corrected）——新增测试共 232 单测全绿，gate 6/6。队列 open 14→12（FV160 限高、B850 小雕槽位两项关闭）。火神产品级升 **supported**（四必填字段全部 S1 可用证据）。**经验沉淀：电商/品牌官网"搜索摘要→WebFetch→浏览器直读"三级递进，JS 渲染页必须浏览器；.com 被反爬时试 .cn**。
- 2026-09-29 v4.10：**Task 7 批次三查证（电源接口 ZOL 路线）+ 官网直抓试探**——新增发现：ZOL 参数页搜索摘要可直接给出接口表逐项数值（业务规格 §11.3 允许的参数媒体来源），航嘉 MVP K850（8pin×4+16pin×1）与 WD750Evo 炫金战神（8pin×2+16pin×1）录入并发布，**电源 16pin 缺口 8→6**。**不录的**：无界PRO 750/850（ZOL 未收录，同品牌 GM750W/昆仑是别的型号不代填）、骨伽 VTE X2（750W 版 8pin 数未确认——部分连接器数据会让规则引擎把未知 8pin 按 0 比较造成误阻断，整组字段一起等齐再录）、机械大师 FX850（官网 m-master.cn 证书过期）、技嘉 P750GS/P650GS（型号身份存疑，ZOL/官网均无此型号）。**官网直抓试探结果**：鑫谷 U503 官网参数在 rar 压缩包（WebFetch 拿不到）、骨伽中国官网已无 FV160（只有 FV270，确认为渠道/下架型号）、技嘉 gigabyte.com 持续 403。U503 显卡限长京东页二度确认 330mm（与"部分渠道 340"冲突未消，摘录如实记录，暂不写入值）。队列现 14 项 open。231 单测 + gate 6/6 全绿。**下一批渠道建议**：下载鑫谷官网 U503 参数 rar、骨伽全球站 VTE X2 说明书 PDF（cougargaming.com.cn/fileadmin/downloads/USERS_MANUAL/VTE-X2_usermanual.pdf）、京东规格表截图通道（§11.3 红线内）逐项确认后录入。
- 2026-09-29 v4.9：**Task 7 批次二查证落地（散热器 A60 + 主板插槽批次）**——录入 6 产品 16 字段：酷里奥 A60（官网 S1：154mm、AM5/LGA1700/LGA1851 [AM4/LGA1200 无本型号直接证据不写入]；产品级升 supported）、技嘉 B650M K（官网：2×M.2+4×SATA）、技嘉 B840M FORCE（官网 S1 全齐：2×DIMM/2×M.2/4×SATA/x16×1 [x4 电气槽不计入 x16 语义]）、技嘉 B850 小雕（S3 评测：4×DIMM/3×M.2）、技嘉 X870 冰雕（官网 S1 全齐：4/4/4/x16×1）、技嘉 B850M FORCE（快科技 S3：3×M.2/4×SATA）。**进队列 11 项**：华硕 B650EM-A（搜索仅推断级且型号名存疑 B650EM-A vs B650M-EM-A）、B850 小雕 sataPorts/pcieX16Slots（"芯片组标配"是推断，红线禁止）、B850M FORCE ramSlots/pcieX16Slots、**8 款电源 16pin 全部**（搜索只返回"认证等级/ATX3.1 推断接口"级数据——获取设计红线明确不采用；技嘉 P750GS/P650GS 型号身份存疑）。纪律体现：推断数据零录入，查证缺口全部带指引进队列。231 单测 + gate:data 6/6 全绿。**v2.11 遗留清单现状：GPU 板长/机箱限长已清（批次一），A60 已清，4→2 主板余项在队列，8 电源待厂商规格书查证。**
- 2026-09-29 v4.8：**Task 7 首批垂直切片查证落地（GPU+机箱，全审核链路首跑）**——查证方式：Web 搜索公开规格页（技嘉官网 403 反爬，来源全部为引用厂商规格的零售页/参数站/电商规格表 → 一律按 **S3** 录入，不盖章，字段状态=supported「有参考资料」，待人工复核升 verified）；**查不到官方数值的不硬填**。录入 4 产品 7 字段：冰猎鹰 5070 EAGLE ICE SFF（290mm/16pin 无 8pin）、火神 4080 SUPER（336mm/16pin）、魔鹰 RX 9070 GRE（287mm 约值/双 8pin）、FV160 显卡限长 380（京东规格表复核通过）；进 missing_field 队列 3 项（MG520 限长+限高无官方数值、U503 限长来源冲突 330/340 且 380 未证实、FV160 限高未公布），MG520/U503 查证指引写入队列 reason。**发布语义补全（重要修复）**：publishProduct 原先只落质量状态不写 spec——现发布 = 按证据链重算 + 把采用值**补缺**写回 spec（已有值绝不覆盖，纠错走 corrected 人工流程），4 产品已发布、值已进 spec（规则引擎可用）、产品质量状态 partial（诚实：其余必填字段仍无证据）。新增脚本 scripts/verify-batch-1-gpu-case.ts（查证录入，可审计重放）+ verify-batch-1-publish.ts（发布步骤）；catalog-review 测试 +1（发布补缺语义）共 231 单测全绿，gate:data 6/6 PASS。遗留：酷里奥 A60（sockets+高度）、4 主板槽数、8 电源 16pin 为下一批。
- 2026-09-29 v4.7：**数据质量 Task 8-9 落地（价格隔离 + 发布门禁），9 任务代码侧全部完成**——Task 8：v10 迁移 price_evidence 增 canonical_product_id / region / review_status（unreviewed→verified/rejected，rejected 终态不可复活；UPDATE 只允许审核状态，价格值永远追加式）；domain schema 加 canonicalProductId/region/reviewStatus；仓储加按 canonicalId/审核状态过滤 + reviewPriceEvidence + priceEvidenceStats；/api/evidence 增 PATCH 审核 + GET 过滤参数；/evidence 页台账补"地区/审核"两列；方案页"经验估算，非实时成交价"提示核实已存在（build-summary-card）。Task 9：`scripts/data-release-gate.ts` 六项数据不变量（G1 schema 版本一致 / G2 无来源 verified=0 / G3 verified 必填字段齐全 / G4 conflicting|stale 降级有事件留痕 / G5 导入批次报告存在 / G6 价格 canonicalId 无悬空），`npm run gate:data` = typecheck+lint+test+数据门禁；对开发库实测 6/6 PASS。同步：E2E 静默纪律再次应验（dev server 开着跑 E2E → ERR_CONNECTION_REFUSED 雪崩 + 超时，杀掉后 40/41）；catalog-quality.spec 断言适配 UI 窗口对质量面板文案的改写（新旧文案都含"质量状态来自字段级证据链"）。**并行窗口进行中**：UI 窗口正在工作区改 hardware/page.tsx（WorkspaceHeader 面板化，保留了我的质量面板）与 v2-workspace.css——本轮提交不含这两个文件；其 navigation.spec 标题断言在 E2E 运行期间半路，归 UI 窗口收尾。230 单测 + 40/41 E2E + lint + build + gate:data 全绿。
- 2026-09-29 v4.6：**数据质量系统 Task 4-6 落地（质量体系全链路打通）**——Task 4：`src/application/catalog-review/service.ts` 人工审核服务（addReviewSource / addReviewEvidence / verifyReviewEvidence [盖章 verifiedAt 并联动来源转 verified] / reviewSourceStatus / markProductStale / publishProduct [只重算落库不引入事实] / mergeProducts [证据来源改挂 + 补缺 + 旧 id 记 merged_into（v9 迁移，所有读取路径过滤）] / getReviewContext）；API：POST /api/catalog/review（七 action 判别联合）+ GET/POST /api/catalog/queue；**所有写操作强制 reviewer 署名**（"Agent 无权发布 verified"的机制保证）；证据计算状态 = 来源状态 + 复核盖章推导（来源 rejected→证据作废、stale→过期、conflicting→视同未复核）。Task 5：BuildItem 加非持久化 fieldQuality 覆盖层 + helpers.ts `gateFieldQuality` 统一质量门（仅 verified/supported 可过）装进全部 12 条规则——conflicting/stale/unknown/rejected/partial 字段一律返回 unknown Finding（evidence 带来源状态与人话原因、missingFields 带字段名），未附加质量层时行为与历史完全一致；质量回归 6 条（GPU 长度/机箱限长/电源连接器/水冷高度/CPU 插槽/向后兼容）。Task 6：`buildQualityOverview` 纯函数（状态分布/来源分层/关键字段完整率/冲突过期率/队列计数与阻塞字段 top5）+ overview API 挂 quality 段（listCatalogQualityRows 轻量行 + evidenceCoverageStats）+ /hardware 页"数据质量"只读面板（复用现有 hw-* 类，未碰 UI 窗口文件）+ catalog-quality.spec E2E。并行窗口同期提交 a87fef3（首页按反馈重做），navigation.spec 正则已由其自行修复；227 单测 + 41 E2E + lint + build 全绿。
- 2026-09-29 v4.5：**数据质量系统 Task 1-3 落地**（实施计划 docs/superpowers/plans/2026-09-28-data-quality-implementation.md）——Task 1：`src/contracts/catalog.ts`（ProductSource/ProductFieldEvidence/DataQualityEvent/PendingCatalogItem/CanonicalProductRecord 五个存储契约）+ `src/domain/catalog/quality.ts` 纯函数（来源等级 S0-S5、字段七态、产品六态、identityMatchOf 身份匹配 [MPN 锚点/变体相斥/两项计分、series 不计分]、computeFieldQuality 四维判定 [排除序→冲突裁定→verified 封顶规则]、computeProductQualityStatus 聚合、isRuleUsable 规则门 [仅 verified/supported 可 pass]）；语义决策：身份不明确证据降级为"仅供参考"而非制造冲突（兄弟变体页面不污染本变体字段），resolved 冲突封顶 supported 待人工复核。Task 2：v8 迁移（四张质量表 + canonical_products 身份/质量列，存量默认 partial，幂等补列）+ evidence-repository（来源状态机 unreviewed→verified/conflicting/stale/rejected、证据追加式、值过 schema 门）+ quality-repository（事件只增不改、队列状态机 open→processing→resolved/dismissed 终态不可复活）+ catalog-repository 扩展（身份列读写、listCatalogRecords 按状态筛选、getCatalogSnapshot/writeCatalogMerge）。Task 3：run.ts 产物 provenance 增 contentHash（sha256）+ fieldMapping 统计；新增 db-import.ts `importBuildcoresBatch` 审计合并（新建 partial 起步、已有只补缺落逐字段证据、冲突留痕降级 conflicting 不覆盖、坏值门口拒绝）+ `npm run catalog:db -- --merge-buildcores` 接线 + `npm run catalog:quality` 只读报表 CLI。新增 40 条测试（domain 27 + infra 13），全量 210 单测 + lint + build 绿。**并行窗口碰撞记录**：UI 窗口同时段在改 page.tsx/v2-workspace.css/home-workbench/design/navigation 四个 spec——按 §11 纪律本轮提交不含其文件；其 navigation.spec.ts:13 正则丢反斜杠（`s*` 应为 `\s*`，首页标题现为"你想配一台 什么样的电脑？"带空格），该 1 条 E2E 失败归 UI 窗口修复；本轮改了 migrate.ts（v8），dev server 必须重启后新表才生效（§0 老坑）。
- 2026-09-29 v4.4：**UI 重构 Task 4-7 完成（参考图三栏工作台全线落地）**——Task 4：方案页重做（workbench 组件化：BuildSummaryCard 摘要卡/BuildPartsTable 可展开清单表/DecisionBanner 真实决策条/AgentProgressCard 时间线/RequirementCard 需求卡；修订输入上顶栏，参考图形态）；Task 5：DIY 页三栏化（删 masthead、类别 tabs 升级为左侧 role=tab 子导航、诊断右栏 aside、主按钮"重新检查"）；Task 6：资料/方案/证据/报告页 CSS 统一（橙竖条标题+面板化+行 hover，DOM 与断言不动）；Task 7：新增 responsive-workbench.spec 16 条（1440/1280/768/390 × 4 页无横向滚动断言）。踩坑三连：① .diy-grid 断点被基础 .sheet.diy-grid 特异性压住（窄屏仍三列溢出）——断点统一加前缀；② heredoc 写 CSS 会中途截断——改用 Edit 追加；③ 子导航 role=tab 后 E2E 的 tablist>button 定位失效——改 tab role 定位。170 单测 + 37 E2E + build 全绿；1440 截图验收方案页/DIY 页对齐参考图。
- 2026-09-28 v4.3：**UI 重构 Task 1-3（参考图三栏工作台）**——用户以两张 image2 参考图拍板新视觉；删除旧"技术规格单"体系（boards/ 母版、前端UI设计_v1.md 深色草案、tmp/imagegen 过程文件、已完成的 M34 过程计划）；参考图落位 `docs/design/reference/`；**新增根目录 `DESIGN.md` 设计契约**（awesome-design-md 方法：token/布局/组件/状态/动效/文案，AI 会话的视觉单一事实源）；theme.css 切 `--wb-*` token（`--rm-*` 保留兼容别名）；新增三栏壳 `src/ui/workbench/`（BrandSidebar 六区导航 / WorkspaceHeader / WorkbenchShell + workbench.css），layout 接线，nav-shell 退役；首页按参考图重做（主区输入面板 + 预算快捷 chips + 页面级右栏"怎么工作/最近方案"）；主按钮全站切橙；ESLint 忽略 `.worktrees/**`（修复 Codex worktree 构建产物导致的 1669 lint errors）。168 单测 + 22 E2E + build 全绿；1440/390 截图验收（D:/tmp/rigmate-m35/）。Task 4-8（方案页/DIY/资料页/响应式/契约确认）待续。
- 2026-09-24 v3.13：M33 产品化收口——检查历史时间线（仓储摘要 + /check/history + DIY 折叠区）+ 品牌 favicon（icon.svg，脚手架 SVG 清理）+ 路由级 loading/error/404 + Dockerfile/.dockerignore（未实测，注记诚实）+ 8 状态截图视觉验收（修复窄屏导航竖排折行真 bug）；166 单测 + 19 E2E。
- 2026-09-23 v3.12：M32 版本差异对比 + DIY 渐进披露——diffProposals 按类别对比相邻版本（无上一版返回空）+ DesignResult.changes 全路径装配 + 方案页"相对上一版的变化"区（换件/新增/不再购置）+ DIY 诊断通过项折叠（问题存在时收起、全通过时展开）；166 单测 + 19 E2E。
- 2026-09-23 v3.11：M31 自然语言修订方案上线——规则式修订（预算/已有硬件两类，歧义不猜）+ LLM 修订（改写完整意图）+ 双轨降级 + 诚实追问 + 方案版本化（version 递增/旧版标记 replaced）+ 生成器支持排除已有硬件类别 + 方案页侧栏调整输入；162 单测 + 19 E2E。
- 2026-09-23 v3.10：M30 可插拔 LLM 意图解析上线——src/infra/llm OpenAI 兼容适配器（结构化输出+超时+无 key 关闭）+ LLM 意图解析（显式预算优先、Zod 校验、失败降级规则解析）+ createDesignRequest 异步化 + 活动流如实标注理解模式与事实纪律；150 单测 + 17 E2E。
- 2026-09-23 v3.9.1：UI 舒适度打磨——首页起步示例条 + 生成中步进指示器 + 方案页加载态（借鉴 Vercel ai-elements 模式，仪器白 token 实现，零依赖）；136 单测 + 17 E2E。
- 2026-09-23 v3.9：M29 自有规格库落库——v7 迁移 canonical_products 表 + 仓储（first-wins 入库/补缺更新只填空位/双端 schema 校验）+ `npm run catalog:db` 初始化与 --update 补缺 CLI + 运行时查库优先/JSON 兜底 + 商品页链接（refUrl + 京东搜索兜底，只链不爬）+ 数据红线修订（ZOL 参数离线导入允许）；评估并否决整体套用 zai-org/ZCode（ADR §3.6），M30 组件候选锁定 Vercel ai-elements（Apache-2.0）；136 单测。
- 2026-09-23 v3.8：M27 产品方向重校准 + M28 目标驱动垂直切片上线——业务规格 V2 / 布局规划 v2 / 视觉母版重写（文档层）；`/` 自然语言目标入口 + `/design/[id]` 审阅工作台 + v6 迁移五表（design_requests/proposals/items/agent_runs/events）+ 意图解析与预算分档生成（规则式，LLM 未接，界面如实标注"经验估算/本地目录按档位挑选"）+ 接受幂等与冲突 409 + 旧工作台迁 `/diy`；修复 IAB 受控输入不同步（FormData 原生提交兜底）；130 单测 + 17 E2E。
- 2026-09-23 v3.7：M26 证据台账上线——v5 迁移 price_evidence 追加式价格快照表 + 领域 schema + 仓储（只增不改）+ GET/POST /api/evidence + /evidence 页（录入表单/台账表/类别过滤，导航转正）；126 单测 + 16 E2E。踩坑重申：改 migrate.ts 后必须重启 dev server。
- 2026-09-23 v3.6：M25 整机复核上线——方案库粘贴配置单（解析器 parse.ts：类别关键词识别/型号名提取/行尾价格提取含千分位与¥、赠品服务行硬跳过、未识别行交用户手动归类）+ 逐行目录候选确认（modelTokenOf 检索，选中带规格并标记来源）+ 一键建项目跑检查跳报告；6 解析器单测用真实样本行回归；124 单测 + 14 E2E。
- 2026-09-23 v3.5：报告页检修打磨（用户反馈）——清单表"型号/关键规格"列名实相符（复用 CATEGORY_META.summary 带出人话规格，空规格弱化标注"规格待补充"）；诊断条款分级呈现：阻断/警告保留完整六要素卡，待补充/通过降为一行式紧凑条款（规则号+具体行动/结论），报告从重复卡片墙变成可扫读文档。
- 2026-09-23 v3.4：M24 报告导出上线——/builds/[id]/report（图框标题栏/摘要数据行/清单规格表/按状态分组诊断条款/数据说明；@media print 打印 PDF；不做总分红线落实）；入口 = 工作台"查看报告↗" + 方案库"报告"链接；report.spec 2 条；118 单测 + 13 E2E。
- 2026-09-22 v3.3：M23 方案库 /projects 上线——项目列表（名称/用途/配件/预算/已计价/更新/打开）、工作台 ?project=id 直达、整机复核入口占位；E2E 新增方案库往返用例；118 单测 + 11 E2E。
- 2026-09-22 v3.2：硬件中心视觉打磨（用户反馈：繁琐/表格不对齐/小字太多）——来源改数字条（34/49/26,121 大号等宽），覆盖表 6 列并 4 列（数字右对齐+表头同向+来源构成紧凑三元"6·0·789"+规格覆盖细条百分比），检索规格列从 JSON 换 CATEGORY_META.summary 人话摘要，导入审计默认折叠，hint 小字全删；E2E 断言"规格列不含 JSON"。设计原则：数据页数字立起来、说明只给一次、结果给人看。
- 2026-09-22 v3.1：M22 系统布局第一步上线——全局导航壳 + /hardware 硬件中心（三层来源计数/类别覆盖矩阵/导入审计/带来源检索）+ /projects、/evidence 占位页 + GET /api/catalog/overview；新增 navigation E2E；118 单测 + 10 E2E。记录 E2E 静默机器纪律与 IAB click 环境怪病。
- 2026-09-22 v3.0：UI 总纲落地——用户参考图评价后制定《系统布局规划》（docs/design/10-系统布局规划.md）：四区导航 + 三步主流程 + 画布复活条件 + 副驾抽屉定位与红线 + 增量迁移五步；清理 nul 垃圾文件，M21 index.html 收编。
- 2026-09-21 v2.12：M21 全系统视觉母版（12 张 SVG + 索引 + 生成脚本；F1 现状规范 8 板 / F2 规划 3 板 / F3 规划 1 板）。
- 2026-09-21 v2.11：人工目录规格查证第一批——BuildCores 交叉核验（XT M3 430/175、O11 VC 408/167+E-ATX、雪豹 249、风魔 208+8pin 修正、B650M K 槽4/x16槽1）+ ZOL/官网参数（S980 400/160、X400 427/176、VK03-M 410/167、FV160 380待复核）；板型修正（FV160/U503/魔蛇=mATX系）。剩余字段（A60高度、EAGLE ICE/火神/魔鹰板长、4款主板槽数、8款电源16pin、3机箱限长限高）因搜索配额 2026-09-28 重置待补查；模板来源注释已标注逐项出处。
- 2026-09-21 v2.10：修复"加入清单没反应"反馈缺陷——操作消息原渲染在页面最底端 footer（校验错误/成功提示用户看不见，用户报告加不成功；排查确认服务端均 201 成功，纯反馈可见性问题）。消息移至表单按钮正下方内联显示（form-feedback），footer 移除消息渲染；E2E 全绿（116 单测 + 9 E2E）。
- 2026-09-21 v2.9：M20 目录批量录入工具方案A（CSV 中文表头模板预填 49 条 + import-manual 命令，宽松归一化/逐行校验整包拒绝/三层合并 种子→人工→BuildCores；116 单测 + 9 E2E）。
- 2026-09-21 v2.8：样本 8→11 份；采纳用户对样本偏差的判断（整机单回避一线配置），收录候选名单增加偏差警示与"整机10+自购10"采集配比，README 同步；新增型号：技嘉 B840M FORCE（首个 B840 入门芯片组样本）、RX 9070 GRE 魔鹰（首个 A 卡样本）、瓦尔基里 GLA360/VK03-M、骨伽 VTE X2 铜牌（缩水典型）等。
- 2026-09-21 v2.7：样本收集 2→8 份（用户收集的 6 张主流电商配置单转录入库，全部录入系统跑检查）；产出国内目录第一批收录候选名单（samples/目录收录候选.md，≈35 条，按样本频次排序）；实证两条录入纪律：候选假阳性（P750GS→Phanteks）必须人工整名确认、无显卡配置的诚实处理（R-PSU-001 报"未添加显卡"）。
- 2026-09-21 v2.6：导入映射修正（真实配置单检验发现：上游 m2_slots 按尺寸展开不可映射、SATA 全零视为未填写）+ 首批 2 份真实配置单样本（samples/，已录入跑通第一轮检查：直播单 6通过/6待补充，抖音整机单 5通过/7待补充）。
- 2026-09-21 v2.5：M19 BuildCores 目录导入器（26,121 条离线导入 + commit 固定 + ODC-By 署名展示 + 审计表 + 目录检索框 + 表单 count 校验修复；107 单测 + 9 E2E）。
- 2026-09-21 v2.4：M18 数据库迁移版本检测（schema_version + 版本化迁移 + 启动日志 + 降级拒绝）。
- 2026-09-20 v2.3：换窗口交接快照（§0）——状态沉淀与接手指引；头部阶段更新为 90%。
- 2026-09-20 v2.2：M17 标准型号目录 v1（34 条种子 + 检索 API + 点选带出 + 来源标记；83 单测 + 9 E2E）+ E2E 运行前重置隔离库。
- 2026-09-20 v2.1：M16 版式 v3「技术规格单」「技术规格单」去 AI 味重构（去卡片/去英文小标签/等宽数字/报告式诊断条款）。
- 2026-09-20 v2.0：M15 版式 v2「仪器台」重做 + E2E 隔离（独立端口/库/构建目录）；开发库测试数据已清理。
- 2026-09-20 v1.9：M14 配件编辑/删除（PATCH/DELETE + 编辑态表单 + 两步确认；77 单测 + 8 E2E）。
- 2026-09-20 v1.8：M13 仪器白主题 + 预算余量计 + 价格/预算录入（E2E 7/7）；§11 冻结解除，前端所有权移交本窗口。
- 2026-09-20 v1.7：M12 尺寸核对示意下架（引擎留库休眠，复活条件 = 标准型号目录上线）。
- 2026-09-20 v1.6：M10 预算后端契约补记（priceCents + budgetSummary，73 测试全绿）；进度快照/§6/§8 同步。
- 2026-09-20 v1.5：M11 WebGL 氛围背景（用户原意的"3D 感"）+ 机器画布降级为尺寸核对示意；补回 §5 标题。
- 2026-09-20 v1.4：M9 前端重写落地（三栏装机台/深色主题/机器画布，§11 契约全保留，E2E 全绿）。
- 2026-09-20 v1.3：前端重写启动——文件冻结与功能契约交接（§11）；本窗口暂停前端文件。
- 2026-09-20 v1.2：新增 M8（删除体验修复 + 历史可辨识 + 测试数据清理）；§6 测试数更正为 58。
- 2026-09-20 v1.1：M7 UI F1 铺底（语义 tokens + 六要素诊断卡，未接线）；代码地图与下一步同步。
- 2026-09-20 v1：首份协同报告，覆盖 Phase 0 → M6 全部里程碑（AI 记录）。
