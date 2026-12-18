# RigMate 数据运营与审核手册

版本：1.0
适用范围：八类硬件规格、目录候选、用户未命中型号、价格证据和兼容规则数据

## 1. 数据建设的实际目标

RigMate 不追求网上所有硬件，而追求一批能支撑装机决策的高质量记录。发布一条产品记录的最低要求是：身份明确、字段明确、来源明确、可复核、不冲突、可撤回。

## 2. 八类硬件字段与来源矩阵

以下字段对应当前 src/domain/build/specs.ts。以后新增字段必须先更新这张矩阵，再更新 schema 和规则。

### CPU

字段：socket、tdpWatts。首选来源：AMD 产品页和规格 PDF、Intel ARK 产品页。审核重点：完整型号、正确代际和变体、socket 封装、TDP 与 PPT 含义。socket 没有一手证据不能用于兼容 pass，功耗含义不清时置 unknown。

### 主板

字段：socket、chipset、ramType、formFactor、ramSlots、m2Slots、sataPorts、pcieX16Slots。首选来源：ASUS、MSI、Gigabyte、ASRock 对应型号规格页和手册。不能把 M.2 支持尺寸条目数当物理槽数量，也不能把所有 PCIe 槽都算作 x16。`chipset` 只收标准型号（B850 / X870E / Z890），是世代判定的身份字段：数据源里的括号备注（"X99（寨板）"）与厂牌前缀（"AMD B850"）属等价归一，形状不符的自由文本一律不写；不从营销名里解析芯片组。

### GPU

字段：lengthMm、tdpWatts、pcie8pin、twelveVhpwr、gpuChip。芯片级功耗可参考 NVIDIA/AMD，长度和接口必须来自具体板卡厂商型号页。芯片级记录没有 lengthMm 时保持 unknown，不能用公版卡长度代表非公版卡。`gpuChip` 是产品芯片名（RTX 5070 / RX 9070 XT / Arc B580），用于世代判定；核心代号（TU102、Navi 44）不是芯片名，不写入该字段。

### 内存

字段：ddrType、sticks。首选来源：内存厂商具体套装型号页。32G 不能自动推断为 2×16G，必须区分单条和套装。

### 存储

字段：interface。首选来源：Samsung、WD、Kioxia 等厂商型号页。M.2 形态和 NVMe/SATA 协议不能混为一谈，未纳入枚举的接口保持 unknown。

### 电源

字段：ratedWatts、pcie8pin、twelveVhpwr。首选来源：电源厂商规格页、规格书和线材表。额定功率不能用峰值替代，只有总功率而没有接口信息时接口字段 unknown。

### 散热器

字段：supportedSockets、heightMm。首选来源：散热器厂商型号页、安装手册和兼容列表。风冷高度与水冷泵头尺寸语义不同，水冷不能把泵头尺寸写入风冷限高规则。

### 机箱

字段：supportedFormFactors、maxGpuLengthMm、maxCoolerHeightMm。首选来源：机箱厂商规格页、安装手册和布局图。显卡限长受前置风扇、冷排和硬盘架影响时，必须记录条件，不能只保存一个无条件数字。

## 3. 来源网站和获取方式

允许从公开的官方产品页、规格页、用户手册和公开 PDF 进行人工或合规离线录入。每次录入保存 URL、页面标题、访问时间、内容哈希和字段摘录。常用来源包括 AMD、Intel、NVIDIA、ASUS、MSI、Gigabyte、ASRock、Kingston、G.Skill、ADATA、Samsung、WD、Kioxia 和对应机箱、电源、散热品牌官网。

域名只是来源线索，不等于每个页面都可靠，必须确认页面对应具体产品变体。

BuildCores OpenDB 作为 S2 结构化补充：用于发现型号、别名和基础字段。导入必须固定 upstream commit、保存 ODC-By 署名和审计；它不能作为价格源，也不能覆盖已经审核的 S1 字段。

参数媒体和第三方评测只用于补缺或交叉核对，记录第三方来源类型和测量口径，不自动升级为厂商事实。

价格当前只接受手动录入、用户提交凭证或授权价格接口。禁止把搜索结果摘要、模型估计、BuildCores 或未审计电商页面当成交事实。

## 4. 录入模板

每条产品字段至少包含：canonicalId、category、manufacturer、series、variant、mpn、fieldPath、value、unit、sourceType、sourceUrl、sourceTitle、sourceVersionOrCommit、capturedAt、identityMatch、evidenceExcerpt、reviewStatus、reviewer、reviewNote。

没有 fieldPath 的来源只能证明产品存在，不能证明所有字段。没有 identityMatch 的规格只能进入 partial 或 unknown。

## 5. 审核队列

建立四类队列：new_product（用户搜索到但目录没有）、missing_field（已有产品缺少规则字段）、conflict（同一字段有不同值）、stale（来源过期或链接变化）。队列记录原始输入、候选匹配、缺失字段、优先级、创建原因、处理人和结果。Agent 不得自行将队列条目发布为 verified。

## 6. 新品人工审核步骤

1. 根据用户原文和别名搜索具体产品。
2. 确认品牌、系列、变体和 MPN。
3. 打开官方型号页面或手册。
4. 只填写 schema 允许的决策字段。
5. 保存字段证据摘录和 URL。
6. 与 BuildCores 或现有记录交叉检查。
7. 运行 schema、单位、类别和重复检查。
8. 对关键字段做第二次人工复核。
9. 发布 verified、supported、partial 或 rejected。
10. 记录 data_quality_event。

## 7. 变体和合并规则

不同品牌、不同 PCB/散热器、不同长度、不同颜色型号、不同内存套装、不同接口版本和不同地区 SKU 不能合并。相同厂商相同 MPN 的大小写/空格差异、明确官方旧名与新名可以合并，但必须保留旧 ID 映射和事件记录。

## 8. 发布状态

verified：关键字段有对应具体变体的 S1/S2 证据且无未解决冲突。supported：来源可信但非一手或有少量非关键缺失。partial：可搜索和部分展示但不能支持所有规则。conflicting：来源冲突，禁止用于通过结论。stale：来源过期，禁止作为最新事实。rejected：身份或字段不可信，不进入候选。

规则引擎必须读取字段质量状态，而不是只读取 JSON 是否存在。

## 9. 更新频率

CPU socket、主板板型和内存类型在产品变更或冲突时复核；GPU 长度、供电、机箱限长和散热器高度在新品、改版或用户纠错时复核；价格每条快照独立过期；来源链接定期检查可达性和内容哈希；高搜索高阻塞条目优先审核。

## 10. 数据发布前检查

每个批次输出新增、更新、合并、拒绝和冲突数量；各类关键字段完整率；字段证据覆盖率；重复率；来源链接失败数；schema 和单位错误数；与上一版本的字段变化；抽样人工复核结果。来源缺失、关键字段静默覆盖或冲突增加但未解释时，批次不能发布。

## 11. 当前代码的改造落点

数据库新增 product_sources、product_field_evidence、data_quality_events、pending_catalog_queue，并扩展 canonical_products 的 manufacturer、series、variant、mpn、quality_status、source_version 和 updated_at。

Domain 新增字段质量状态、来源等级、证据覆盖率和冲突合并纯函数。规则引擎在字段状态为 unknown、conflicting 或 stale 时返回 unknown。

Import 扩展 src/infra/catalog-import/run.ts 和 map.ts，把 upstream commit、字段映射、导入批次和来源摘要写入审计，禁止无来源创建新品。

Application 新增 catalog review service，提供创建待审核、接受字段、驳回、合并、标记过期和发布批次操作。UI 先做只读质量报表和待审核列表，再做编辑表单。

## 12. 最小可行数据计划

第一批不要导入几十万条，先建设 100–300 个高频且能被官方资料复核的产品变体：常用 CPU 和主板组合、常见显卡具体品牌变体、常见机箱和电源、常见风冷、常见内存套装和 NVMe 固态。每条先补齐影响兼容的字段，价格另行维护。

## 13. 对外表达

产品不写“100% 准确”“全网最低价”“权威数据库”。建议显示：规格来源、已核验字段数量、待补充字段、价格地区/渠道/日期、兼容规则和未知项。可信来自可复核过程，而不是口号。

## 14. hw-agent 数据集的复核裁定（2026-12-17）

现状必须说清楚：候选池主力 hw-agent 精选库（1181 条）**没有逐条出处**，README 写的"官网规格页 / 京东规格实采、人工校验"无法逐字段回溯。实测它既有整条幻觉（微星 MPG Z860——Intel 800 系没有这个芯片组；RTX 4050——只有笔记本版本），也有成批的系统性错值（Ryzen 9000 120W 档的 PPT 被写成 TDP；12/13 代 Intel 与 Core Ultra 5 的 PL2 多处不符；8 条 RTX 20 系被写成 GTX）。其中 PPT / PL2 直接进电源规格计算。

处理方式不是改数据集文件（下次采集会被覆盖），而是复核裁定文件 `data/catalog/hwagent-review.json`：

- `quarantine`：整条隔离。库内 `quality_status → rejected` 并留质量事件；不再进候选池。
- `corrections`：字段更正，三种写法。`exact` 改原始字段，要求 `from` 与当前数据集值完全相等；`replace` 做字符串替换，要求 `find` 子串存在；`override` 改**映射后的 spec 字段**（原始字段是自由文本、`exact` 表达不了时用，如 `pcie_slots` → `pcieX16Slots`），要求 `from` 与当前映射值相等，`value: null` 表示置空——对不上导入直接报错，裁定过期必须重新复核。
- 每条裁定必须带证据（url + 原文摘录 + 抓取日期）。官网优先；拿不到官网原文时如实标注来源等级，两源冲突又无法裁决的字段**留空，不猜**。
- 导入（`npm run catalog:import-hw -- --db`）确定性套用裁定；门禁 G7 保证已隔离的行不会因重导复活。
- 裁定是复核决策，由复核人写入（人，或受人委托、逐条带官网证据的 Agent）。采集与导入代码不得自动改写这个文件；脚本只能产出草稿（`--emit-corrections`）。

复核线索从哪来：`npm run catalog:crosscheck-hw`（只读）拿 BuildCores OpenDB 做三件事——身份比对（型号数字会跨厂撞车，命中必须厂牌 + 插槽都一致）、字段比对（两源都有的数值不一致就列出）、枚举检查（芯片组/插槽不在已知集合里直接标红）。报告写 `data/report/hwagent-crosscheck.json`。"找不到"不等于"错误"：大陆特供型号 BuildCores 本来就少。两份第三方源各错各的槽数，只能厂商官网裁决（§16）。

## 15. 平台世代表维护

`src/domain/catalog/generations.ts` 是"新装机该优先哪一代"的唯一事实源，是数据不是提示词。改动规则：

- 改任何一行都要带新的出处、摘录、抓取日期，并更新 `GENERATION_TABLE_VERSION`；模块加载即做 schema 校验与 GPU 样例顺序自检，坏表在测试期就炸。
- **季度复核一次**，外加**新平台/新系列上市时立即复核**（Intel、AMD 新插槽与芯片组，NVIDIA / AMD / Intel 新显卡系列）。只盯 `current` 行：它们的证据超过 183 天，门禁 G8 失败。
- 状态判定规则固定：`current` 官网当前主推的最新一代；`prior` 被取代恰好一代且官网仍保留；`legacy` 被取代两代及以上或官网页面已下线；`out_of_scope` 非消费级台式机。
- 新增品类字段时同步 `resolveGeneration`：世代只认结构化字段（主板 `chipset`、CPU `socket`、显卡 `gpuChip`），解析不到返回 null。
- 大陆网络直连情况（2026-12-17 实测）：AMD、NVIDIA 中国站、TechPowerUp、msi.cn、asus.com.cn、ZOL 可达；维基百科超时；intel.com 网页对本机拒绝访问（Intel 芯片组简报 PDF 在 `cdrdv2-public.intel.com` 可下载，ARK 规格页需换通道抓取）；京东规格参数匿名拿不到（搜索进风控、移动端只有标题和商品介绍），只能人工截图/粘贴。msi.com 全球站对本机返回 403，只有 msi.cn 可用。

## 16. 厂商官网一手核验（以 msi.cn 为例）

`npm run catalog:verify-msi` 把 hw-agent 里的微星主板逐块对照 msi.cn 规格页，是目前把 `supported` 推向 `verified` 的证据来源。流程是固定套路，换品牌照搬：

1. **解析器只读结构化行**（`src/infra/catalog-import/cn/msi-nuxt.ts`）：字段只从它所属的标签行取，带「标签: 原文」摘录；同一行出现多个不同数值、或汇总数与逐槽明细对不上，判歧义不取。msi.cn 同一套行结构有两种标签——新页面英文长行（CPU / Memory / Storage…），AM4 老型号中文短行（CPU 插槽 / 内存插槽数 / M.2 接口…）。
2. **哪些型号存在以厂商 sitemap 为准**，不靠猜 URL。msi.cn 的产品 sitemap 不含已停产老型号（B450 实测仍有完整规格页），所以没收录的也要再试一次；返回 200 但只有空壳（约 35KB、无规格行）才算没有。"中文站没有"不等于"型号不存在"，也不能据此隔离。
3. **身份核对先于一切**：官网 Product Name 必须与数据集 name_en 一致；写法差异（D4 / D5 / DDR4 后缀、省略 PRO 前缀）走脚本里的白名单并写明理由。名字对上但内存代次不同，说明打开的是同家族的另一个版本（DDR4 / DDR5 各一页），不能拿它当更正依据。
4. **先 dry-run 比对，再更正，最后补证据**：`--emit-corrections` 出裁定草稿 → 人工并入 `hwagent-review.json` → 重导 → `--write` 经正式审核链路录 S1 证据。库内规格、数据集有效值、官网三者不一致的板子一律跳过——否则下次重导会把官网值冲回去。写库前脚本自动备份到 `data/backups/`。
5. **Agent 只录证据、不盖章**：证据保持未复核 → 字段 `supported`；人工盖章（`verifyReviewEvidence`）后才 `verified`。重算会降级（官网缺必填字段）时不发布，保持库内现状。

字段口径（以官网写法为准，数据集常与之不符）：

- `pcieX16Slots` = **物理 x16 长度插槽数**，电气 x4 / x1 的 x16 长度槽也算（msi.cn Slot 行「Nx PCI-E x16 插槽（数量）」）。hw-agent 的 `pcie_slots` 按电气 lanes 描述，映射后只等于直连 x16 槽数，系统性偏低。
- `m2Slots` = **板载 M.2 槽数**。旗舰板的「(Qty)」含扩展卡（MEG X870E GODLIKE 写 7x，其中 2 个在 XPANDER 卡上），页面写明 "Supports onboard Nx M.2 slots" 时以板载数为准。
- 数量行里 `supports up to PCIe 5.0 x4` 的 4 是 lanes，不是槽数。

2026-12-18 微星实况：52 块里 37 块在 msi.cn 核对通过（32 块名字完全一致、5 块白名单等价），15 块中文站没有；294 个字段比对，修正前 41 处不一致（x16 槽数 22、M.2 12、SATA 5、板型 1、芯片组 1），已全部按官网更正并录入 294 条 S1 证据。两处官网给不出确定值，如实留空：MPG X870I EDGE TI EVO WIFI 的 M.2（页面汇总写 1x、明细列 3 个，数据集写 3，置空待人工确认）、MPG Z790 EDGE WIFI 的插槽（页面没写，数据集值保留但无证据）。
