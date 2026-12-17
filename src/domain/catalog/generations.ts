import { z } from "zod";
import type { BuildItemCategory } from "@/domain/build/types";

/**
 * 平台世代表——"新装机该优先哪一代"的唯一事实源。它是数据，不是提示词。
 *
 * 为什么不写进系统提示词：受约束选件里模型本来只能照抄候选 ID，世代偏好决定的是
 * **谁能进默认候选池、谁排前面**；而"哪一代是当前主流"会随新品上市过期
 * （Intel LGA1851 之后的新平台已在路上），写死在提示词里到期就成了幻觉源。
 *
 * 纪律：
 * - 每一行必须有出处（厂商官网优先）、原文摘录、抓取日期；
 * - 解析不到就返回 null（中性排序），绝不从营销名里猜芯片组/系列——
 *   芯片组/芯片名/插槽只认 spec 里的结构化字段（chipset / gpuChip / socket）；
 * - 数据门禁 G8：current 行的证据超过 183 天即门禁失败，必须重新核对官网。
 *
 * status 判定规则（可审计）：
 *   current      厂商官网当前主推的最新一代（列在当前产品线页面上）
 *   prior        被取代恰好一代，官网仍保留页面/仍在售；新装机可选，排序不加不减分
 *   legacy       被取代两代及以上，或官网页面已下线；不进默认候选池，用户点名可用
 *   out_of_scope 非消费级台式机（服务器/工作站/HEDT/专业卡/计算卡/矿卡），按 legacy 处理
 */

/** 世代表版本：内容变更必须换版本号（候选理由会带上它，事件可回溯到具体一版） */
export const GENERATION_TABLE_VERSION = "gen-2026-12-17";

/** current 行证据的最大年龄（天）；超过即视为过期（G8） */
export const GENERATION_MAX_AGE_DAYS = 183;

export const generationStatusSchema = z.enum(["current", "prior", "legacy", "out_of_scope"]);
export type GenerationStatus = z.infer<typeof generationStatusSchema>;

const evidenceSchema = z.object({
  /** URL，或仓库内文档路径（仅 scope 级证据用路径） */
  url: z.string().min(1),
  quote: z.string().min(1),
  capturedAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  /** official = 厂商官网；third_party = 专业第三方数据库；scope = 产品范围决策 */
  level: z.enum(["official", "third_party", "scope"]),
});
export type GenerationEvidence = z.infer<typeof evidenceSchema>;

const rowBase = {
  id: z.string().regex(/^[a-z0-9-]+$/),
  label: z.string().min(1),
  /** 所属平台：AM5 / LGA1851 / NVIDIA GeForce / AMD Radeon … */
  platform: z.string().min(1),
  status: generationStatusSchema,
  evidence: z.array(evidenceSchema).min(1),
  note: z.string().optional(),
};

const chipsetRowSchema = z.object({
  ...rowBase,
  kind: z.literal("chipset"),
  /** 标准芯片组型号（大写，无空格）：B850 / X870E / Z890 */
  key: z.string().regex(/^[A-Z]{1,3}\d{2,4}[A-Z]{0,2}$/),
  socket: z.string().min(1),
});
const socketRowSchema = z.object({
  ...rowBase,
  kind: z.literal("socket"),
  /** 归一化插槽名（大写，无空格连字符）：AM5 / LGA1851 */
  key: z.string().regex(/^[A-Z0-9]{3,8}$/),
});
const gpuSeriesRowSchema = z.object({
  ...rowBase,
  kind: z.literal("gpu_series"),
  /** 系列键：rtx-50 / rx-9000 / arc-b */
  key: z.string().regex(/^[a-z0-9-]+$/),
  /** 作用于 gpuChip 的正则（大小写不敏感，自左匹配）；按数组顺序首个命中生效 */
  pattern: z.string().min(1),
  /** 自检样例：每条必须命中本行，且不得命中排在前面的行 */
  examples: z.array(z.string().min(1)).min(1),
});

export const generationRowSchema = z.discriminatedUnion("kind", [socketRowSchema, chipsetRowSchema, gpuSeriesRowSchema]);
export type GenerationRow = z.infer<typeof generationRowSchema>;

export const generationTableSchema = z.array(generationRowSchema).superRefine((rows, ctx) => {
  const ids = new Set<string>();
  for (const row of rows) {
    if (ids.has(row.id)) ctx.addIssue({ code: z.ZodIssueCode.custom, message: `世代表 id 重复：${row.id}` });
    ids.add(row.id);
    if (row.status === "current") {
      for (const ev of row.evidence) {
        if (ev.level === "scope") ctx.addIssue({ code: z.ZodIssueCode.custom, message: `${row.id}：current 行不能只靠范围决策当证据` });
      }
    }
  }
  const keys = new Map<string, string>();
  for (const row of rows) {
    if (row.kind === "gpu_series") continue;
    const group = row.kind;
    const key = `${group}:${row.key}`;
    if (keys.has(key)) ctx.addIssue({ code: z.ZodIssueCode.custom, message: `世代表 ${group} 键重复：${row.key}（${keys.get(key)} / ${row.id}）` });
    keys.set(key, row.id);
  }
  // GPU 系列按顺序首个命中：自检样例不得被前面的行抢先命中
  const gpuRows = rows.filter((row): row is z.infer<typeof gpuSeriesRowSchema> => row.kind === "gpu_series");
  const compiled: Array<{ row: z.infer<typeof gpuSeriesRowSchema>; regex: RegExp }> = [];
  for (const row of gpuRows) {
    try {
      compiled.push({ row, regex: new RegExp(row.pattern, "i") });
    } catch {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: `${row.id}：pattern 不是合法正则` });
    }
  }
  compiled.forEach(({ row, regex }, index) => {
    for (const example of row.examples) {
      const first = compiled.findIndex((item) => item.regex.test(example));
      if (first !== index) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: `${row.id}：样例「${example}」被第 ${first} 行抢先命中（应为第 ${index} 行）` });
      }
    }
  });
});

// ---- 出处（2026-12-17 本机抓取）----

const D = "2026-12-17";
const AMD_AM5 = "https://www.amd.com/en/products/processors/chipsets/am5.html";
const AMD_AM4 = "https://www.amd.com/en/products/processors/chipsets/am4.html";
const AMD_RADEON = "https://www.amd.com/en/products/graphics/desktops/radeon.html";
const BUILDCORES_GPU = "https://github.com/buildcores/buildcores-open-db/tree/4bbac3cd57a57cef3b017b24c2b664361cb886c8/open-db/GPU";
const BUILDCORES_ARC_QUOTE =
  "Intel Arc A770 releaseYear 2022 · Arc A750 2022/2024 · Arc A580 2023 · Arc A380 2022/2023 · Arc A310 2023 · Arc B580 releaseYear 2024 · Arc B570 releaseYear 2025（各记录 metadata.releaseYear）";
const INTEL_800_BRIEF = "https://cdrdv2-public.intel.com/842318/intel-800-series-chipset-brief-public.pdf";
const INTEL_14TH_GEN_COMPAT = "https://www.intel.com/content/www/us/en/support/articles/000096847/processors.html";
const NV_50 = "https://www.nvidia.cn/geforce/graphics-cards/50-series/";
const NV_40 = "https://www.nvidia.cn/geforce/graphics-cards/40-series/";
const NV_30 = "https://www.nvidia.cn/geforce/graphics-cards/30-series/";
const NV_20 = "https://www.nvidia.cn/geforce/graphics-cards/20-series/";
const NV_16 = "https://www.nvidia.cn/geforce/graphics-cards/16-series/";
const NV_10 = "https://www.nvidia.cn/geforce/graphics-cards/10-series/";
const SCOPE_DOC = "docs/PC_DIY_装机助手_业务逻辑规格_v1.md";

const ev = (url: string, quote: string, level: GenerationEvidence["level"] = "official"): GenerationEvidence => ({
  url,
  quote,
  capturedAt: D,
  level,
});

const AM5_CURRENT_QUOTE =
  "That means you can choose any Socket AM5 board for AMD Ryzen 7000, 8000, and 9000 compatibility.";
const AM5_600_SERIES_QUOTE = "(A BIOS update may be required for Ryzen 8000 and 9000 series processors on 600 series boards.)";
const INTEL_800_QUOTE =
  "Intel 800 Series Chipsets with Intel Core Ultra Desktop Processors (Series 2) — CHIPSET H810 (Value) / CHIPSET B860 (Mainstream) / CHIPSET Z890 (Enthusiast)";
const INTEL_1700_QUOTE =
  "Intel Core Desktop processors (14th gen) use the LGA1700 socket and require motherboards based on Intel 700 Series Desktop Chipsets and Intel 600 Series Desktop Chipsets.";
const INTEL_OLD_GEN_QUOTE =
  "11th Gen, 10th Gen, 9th Gen, 8th Gen, 7th Gen and 6th Generation Intel Desktop Processors aren't compatible";
const SCOPE_QUOTE = "面向消费级台式机 DIY。服务器、工作站、HEDT（至强、线程撕裂者）、专业卡 / 计算卡 / 矿卡不在推荐范围内（产品范围，2026-12-17 用户确认）";

const am5 = (key: string, status: GenerationStatus, quote: string, note?: string): GenerationRow => ({
  kind: "chipset",
  id: `chipset-${key.toLowerCase()}`,
  key,
  socket: "AM5",
  label: `AMD ${key}`,
  platform: "AM5",
  status,
  evidence: [ev(AMD_AM5, quote)],
  ...(note ? { note } : {}),
});

const socketRow = (id: string, key: string, label: string, status: GenerationStatus, evidence: GenerationEvidence[], note?: string): GenerationRow => ({
  kind: "socket",
  id,
  key,
  label,
  platform: key,
  status,
  evidence,
  ...(note ? { note } : {}),
});

const outOfScope = (id: string, key: string, label: string): GenerationRow =>
  socketRow(id, key, label, "out_of_scope", [ev(SCOPE_DOC, SCOPE_QUOTE, "scope")], "服务器 / 工作站平台，不在消费级台式机范围");

const gpu = (
  key: string,
  label: string,
  status: GenerationStatus,
  pattern: string,
  examples: string[],
  evidence: GenerationEvidence[],
  note?: string,
): GenerationRow => ({
  kind: "gpu_series",
  id: `gpu-${key}`,
  key,
  label,
  platform: label.startsWith("NVIDIA") ? "NVIDIA GeForce" : label.startsWith("AMD") ? "AMD Radeon" : label.startsWith("Intel") ? "Intel Arc" : "其他",
  status,
  pattern,
  examples,
  evidence,
  ...(note ? { note } : {}),
});

const NV_OLD = [ev(NV_10, "页面未找到 | NVIDIA（RTX 10 系产品页已下线，404）"), ev(NV_40, "RTX 4060 RTX 3060 RTX 2060 GTX 1060")];

export const GENERATION_TABLE_RAW: GenerationRow[] = [
  // ---------- CPU 插槽 ----------
  socketRow("socket-am5", "AM5", "AMD AM5", "current", [ev(AMD_AM5, AM5_CURRENT_QUOTE)], "Ryzen 7000 / 8000 / 9000 同插槽，9000 为最新一代"),
  socketRow("socket-am4", "AM4", "AMD AM4", "prior", [ev(AMD_AM4, "AMD Socket AM4 Chipsets | Specs & CPU Compatibility — AMD B550 Chipset PCIe 4.0 Ready for AMD Ryzen processors")], "官网仍保留芯片组页面；被 AM5 取代，入门/升级老平台可选"),
  socketRow("socket-lga1851", "LGA1851", "Intel LGA1851", "current", [ev(INTEL_800_BRIEF, INTEL_800_QUOTE)], "Core Ultra 200S（Arrow Lake）"),
  socketRow("socket-lga1700", "LGA1700", "Intel LGA1700", "prior", [ev(INTEL_14TH_GEN_COMPAT, INTEL_1700_QUOTE)], "12–14 代；14 代是该插槽最后一代主流桌面 CPU，已被 LGA1851 取代"),
  socketRow("socket-lga1200", "LGA1200", "Intel LGA1200", "legacy", [ev(INTEL_14TH_GEN_COMPAT, INTEL_OLD_GEN_QUOTE, "official")], "10 / 11 代；被 LGA1700、LGA1851 取代两代"),
  socketRow("socket-lga1151", "LGA1151", "Intel LGA1151", "legacy", [ev(INTEL_14TH_GEN_COMPAT, INTEL_OLD_GEN_QUOTE)], "6–9 代；被取代三代以上"),
  socketRow("socket-lga1150", "LGA1150", "Intel LGA1150", "legacy", [ev(INTEL_14TH_GEN_COMPAT, INTEL_OLD_GEN_QUOTE)], "4 代"),
  socketRow("socket-lga2011-3", "LGA20113", "Intel LGA2011-3", "legacy", [ev(INTEL_14TH_GEN_COMPAT, INTEL_OLD_GEN_QUOTE)], "Haswell-E / X99（含寨板）；键为归一化写法 LGA2011-3 → LGA20113"),
  outOfScope("socket-str5", "STR5", "AMD sTR5"),
  outOfScope("socket-lga4677", "LGA4677", "Intel LGA4677"),

  // ---------- 主板芯片组：AMD AM5 ----------
  am5("X870E", "current", "AMD X870E Chipset When only the fastest will do, an AMD X870E motherboard delivers."),
  am5("X870", "current", "AMD X870 Chipset For high-performance customization"),
  am5("B850", "current", "AMD B850 platform is ready to power your desktop for years to come."),
  am5("B840", "current", "AMD B840 Platform is your entry point into modern desktop experiences"),
  am5("A620A", "current", "AMD A620 / A620A / PRO 600 Chipset If you need essential performance, an AMD A620 / A620A / PRO600 motherboard is your perfect starting point."),
  am5("A620", "current", "AMD A620 / A620A / PRO 600 Chipset If you need essential performance, an AMD A620 / A620A / PRO600 motherboard is your perfect starting point."),
  am5("X670E", "prior", AM5_600_SERIES_QUOTE, "600 系：不再单列于 AM5 页面，仍兼容 Ryzen 9000（可能需刷 BIOS）"),
  am5("X670", "prior", AM5_600_SERIES_QUOTE, "600 系：不再单列于 AM5 页面，仍兼容 Ryzen 9000（可能需刷 BIOS）"),
  am5("B650E", "prior", AM5_600_SERIES_QUOTE, "600 系：不再单列于 AM5 页面，仍兼容 Ryzen 9000（可能需刷 BIOS）"),
  am5("B650", "prior", AM5_600_SERIES_QUOTE, "600 系：不再单列于 AM5 页面，仍兼容 Ryzen 9000（可能需刷 BIOS）"),

  // ---------- 主板芯片组：AMD AM4（插槽上一代 → 全部 prior） ----------
  ...(["X570", "B550", "A520", "X470", "B450"] as const).map(
    (key): GenerationRow => ({
      kind: "chipset",
      id: `chipset-${key.toLowerCase()}`,
      key,
      socket: "AM4",
      label: `AMD ${key}`,
      platform: "AM4",
      status: "prior",
      evidence: [ev(AMD_AM4, `AMD Socket AM4 Chipsets | Specs & CPU Compatibility — AMD ${key} Chipset`)],
      note: "AM4 插槽已被 AM5 取代；官网仍保留页面，入门/升级老平台可选",
    }),
  ),

  // ---------- 主板芯片组：Intel LGA1851 ----------
  ...(["Z890", "B860", "H810"] as const).map(
    (key): GenerationRow => ({
      kind: "chipset",
      id: `chipset-${key.toLowerCase()}`,
      key,
      socket: "LGA1851",
      label: `Intel ${key}`,
      platform: "LGA1851",
      status: "current",
      evidence: [ev(INTEL_800_BRIEF, INTEL_800_QUOTE)],
    }),
  ),

  // ---------- 主板芯片组：Intel LGA1700（插槽上一代 → 全部 prior） ----------
  ...(["Z790", "B760", "H770", "H610", "Z690", "B660"] as const).map(
    (key): GenerationRow => ({
      kind: "chipset",
      id: `chipset-${key.toLowerCase()}`,
      key,
      socket: "LGA1700",
      label: `Intel ${key}`,
      platform: "LGA1700",
      status: "prior",
      evidence: [ev(INTEL_14TH_GEN_COMPAT, INTEL_1700_QUOTE)],
    }),
  ),

  // ---------- 主板芯片组：Intel LGA1200 及更早 ----------
  ...(["Z590", "B560", "H510", "Z490", "B460", "H410"] as const).map(
    (key): GenerationRow => ({
      kind: "chipset",
      id: `chipset-${key.toLowerCase()}`,
      key,
      socket: "LGA1200",
      label: `Intel ${key}`,
      platform: "LGA1200",
      status: "legacy",
      evidence: [ev(INTEL_14TH_GEN_COMPAT, INTEL_OLD_GEN_QUOTE)],
    }),
  ),
  {
    kind: "chipset",
    id: "chipset-x99",
    key: "X99",
    socket: "LGA2011-3",
    label: "Intel X99",
    platform: "LGA2011-3",
    status: "legacy",
    evidence: [ev(INTEL_14TH_GEN_COMPAT, INTEL_OLD_GEN_QUOTE)],
    note: "Haswell-E / Broadwell-E 平台，现多为寨板",
  },
  {
    kind: "chipset",
    id: "chipset-b85",
    key: "B85",
    socket: "LGA1150",
    label: "Intel B85",
    platform: "LGA1150",
    status: "legacy",
    evidence: [ev(INTEL_14TH_GEN_COMPAT, INTEL_OLD_GEN_QUOTE)],
    note: "4 代平台，现多为寨板",
  },

  // ---------- 显卡系列（按顺序首个命中）----------
  gpu(
    "out-of-scope",
    "非消费级显卡",
    "out_of_scope",
    "^(RTX A\\d{3,4}|RTX \\d{4} Ada|RTX \\d{4} Generation|Quadro|Tesla|T\\d{3,4}\\b|L\\d{2}S?\\b|P1\\d{2}-\\d{3})",
    ["RTX A4000", "RTX 5880 Ada", "RTX 5000 Ada Generation", "Quadro P2200", "Tesla T4", "T400", "T1000", "L40S", "P106-100"],
    [ev(SCOPE_DOC, SCOPE_QUOTE, "scope")],
    "专业卡 / 计算卡 / 矿卡，不在消费级台式机范围",
  ),
  gpu("rtx-50", "NVIDIA GeForce RTX 50", "current", "^RTX 50\\d{2}", ["RTX 5090", "RTX 5070 Ti", "RTX 5060 Ti 16GB", "RTX 5050"], [
    ev(NV_50, "NVIDIA Blackwell 架构解锁路径追踪的全新逼真效果…GeForce RTX 50 系列带来电影级视觉效果和前所未有的速度"),
  ]),
  gpu("rtx-40", "NVIDIA GeForce RTX 40", "prior", "^RTX 40\\d{2}", ["RTX 4090", "RTX 4080 SUPER", "RTX 4060"], [
    ev(NV_40, "性能 RTX 4090 D RTX 4080 SUPER RTX 4070 Ti SUPER RTX 4070 SUPER RTX 4070 RTX 4060 Ti RTX 4060"),
  ], "被 RTX 50 取代一代；官网产品页仍在线"),
  gpu("rtx-30", "NVIDIA GeForce RTX 30", "legacy", "^RTX 30\\d{2}", ["RTX 3090 Ti", "RTX 3080 12GB", "RTX 3060 8GB"], [
    ev(NV_30, "规格 GeForce RTX 3090 Ti、GeForce RTX 3090、GeForce RTX 3080 Ti、GeForce RTX 3080、GeForce RTX 3070 Ti、GeForce RTX 3070、GeForce RTX 3060 Ti、GeForce RTX 3060（去标签后的页面规格列表）"),
  ], "被 RTX 40、RTX 50 取代两代"),
  gpu("rtx-20", "NVIDIA GeForce RTX 20", "legacy", "^RTX 20\\d{2}", ["RTX 2080 Ti", "RTX 2060 SUPER"], [
    ev(NV_20, "页面未找到 | NVIDIA（RTX 20 系产品页已下线，404）"),
    ev(NV_40, "RTX 4060 Ti RTX 3060 Ti RTX 2060 SUPER GTX 1070"),
  ]),
  gpu("gtx-16", "NVIDIA GeForce GTX 16", "legacy", "^GTX 16\\d{2}", ["GTX 1660 SUPER", "GTX 1650 GDDR6"], [
    ev(NV_16, "GeForce GTX 16系列 - 适用于笔记本电脑和台式电脑的游戏显卡 | NVIDIA"),
  ], "被 RTX 30 / 40 / 50 取代三代"),
  gpu("gtx-10", "NVIDIA GeForce GTX 10", "legacy", "^GTX 10\\d{2}", ["GTX 1080 Ti", "GTX 1060 5GB"], NV_OLD, "被取代四代；产品页已下线"),
  gpu("gt", "NVIDIA GT / GTX 9xx 7xx / TITAN", "legacy", "^(GT \\d{3}|GTX [79]\\d{2}|TITAN)", ["GT 1030", "GTX 980 Ti", "GTX 750 Ti", "TITAN Xp"], NV_OLD, "2014–2017 年产品"),
  gpu("rx-9000", "AMD Radeon RX 9000", "current", "^RX 9\\d{3}\\b", ["RX 9070 XT", "RX 9070 GRE", "RX 9060 XT 16GB", "RX 9050"], [
    ev(AMD_RADEON, "Radeon RX 9070 XT Radeon RX 9070 Radeon RX 9070 GRE Radeon RX 9060 XT (16GB)"),
  ]),
  gpu("rx-7000", "AMD Radeon RX 7000", "prior", "^RX 7\\d{3}\\b", ["RX 7900 XTX", "RX 7800 XT", "RX 7600", "RX 7650 GRE"], [
    ev(AMD_RADEON, "AMD Radeon RX 7000 Series Graphics AMD Radeon RX 6000 Series Graphics"),
  ], "被 RX 9000 取代一代；官网仍保留系列入口"),
  gpu("rx-6000", "AMD Radeon RX 6000", "legacy", "^RX 6\\d{3}\\b", ["RX 6950 XT", "RX 6650 XT", "RX 6600"], [
    ev(AMD_RADEON, "AMD Radeon RX 7000 Series Graphics AMD Radeon RX 6000 Series Graphics"),
  ], "被 RX 7000、RX 9000 取代两代"),
  gpu("radeon-old", "AMD Radeon RX 5000 及更早", "legacy", "^(RX \\d{3}(?!\\d)|RX 5\\d{3}\\b|RX Vega|Radeon VII)", ["RX 580 2048SP", "RX 560D", "RX 5700 XT", "RX Vega 56", "Radeon VII"], [
    ev(AMD_RADEON, "AMD Radeon RX 7000 Series Graphics AMD Radeon RX 6000 Series Graphics"),
  ], "官网桌面 Radeon 页面已不列出"),
  gpu("arc-b", "Intel Arc B", "current", "^Arc B\\d{3}", ["Arc B580", "Arc B570"], [
    ev(BUILDCORES_GPU, BUILDCORES_ARC_QUOTE, "third_party"),
    ev("https://www.techpowerup.com/gpu-specs/arc-b570.c4245", "Intel Arc B570 Specs | TechPowerUp GPU Database", "third_party"),
  ], "Battlemage（B580 2024 / B570 2025），Intel 当前一代消费级独显；Intel 官网对本机拒绝访问，出处为结构化第三方库"),
  gpu("arc-a", "Intel Arc A", "prior", "^Arc A\\d{3}", ["Arc A770 16GB", "Arc A380"], [
    ev(BUILDCORES_GPU, BUILDCORES_ARC_QUOTE, "third_party"),
  ], "Alchemist（2022–2023），被 Arc B 取代一代"),
];

/** 解析并自检后的世代表（模块加载即校验：坏表在测试期就炸，不留到线上） */
export const GENERATION_TABLE: GenerationRow[] = generationTableSchema.parse(GENERATION_TABLE_RAW);

const SOCKET_BY_KEY = new Map(GENERATION_TABLE.filter((row) => row.kind === "socket").map((row) => [row.key, row] as const));
const CHIPSET_BY_KEY = new Map(GENERATION_TABLE.filter((row) => row.kind === "chipset").map((row) => [row.key, row] as const));
const GPU_SERIES = GENERATION_TABLE.filter((row): row is z.infer<typeof gpuSeriesRowSchema> => row.kind === "gpu_series").map((row) => ({
  row,
  regex: new RegExp(row.pattern, "i"),
}));

/** 排序得分：current 加分、prior 中性、legacy / out_of_scope 重罚并在默认池策略里剔除 */
export const GENERATION_SCORE: Record<GenerationStatus, number> = {
  current: 6,
  prior: 0,
  legacy: -30,
  out_of_scope: -30,
};

export type GenerationMatch = {
  id: string;
  key: string;
  label: string;
  status: GenerationStatus;
  score: number;
  /** 给模型与用户看的可解释理由（短，进候选摘要） */
  reason: string;
};

/** 去掉前缀、空白与连字符：Socket AM5 → AM5；LGA 1851 → LGA1851；sTR5 → STR5 */
export function normalizeSocketKey(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value.toUpperCase().replace(/^(SOCKET|INTEL|AMD)\s+/i, "").replace(/[^A-Z0-9]/g, "");
  return cleaned.length >= 2 ? cleaned : null;
}

export function normalizeChipsetKey(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value.toUpperCase().replace(/^(AMD|INTEL)\s+/i, "").replace(/\s+/g, "");
  return cleaned.length >= 2 ? cleaned : null;
}

function matchOf(row: GenerationRow, key: string): GenerationMatch {
  const status = row.status;
  const reason =
    status === "current"
      ? `世代：${row.label} 当前在售主流`
      : status === "prior"
        ? `世代：${row.label} 上一代，仍在售`
        : status === "legacy"
          ? `世代：${row.label} 已被取代，新装机默认不选`
          : `世代：${row.label} 非消费级，默认不选`;
  return { id: row.id, key, label: row.label, status, score: GENERATION_SCORE[status], reason };
}

/**
 * 候选 → 世代。只读 spec 里的结构化字段：
 * - motherboard：spec.chipset（标准型号，精确匹配）
 * - cpu：spec.socket（归一化后精确匹配）
 * - gpu：spec.gpuChip（产品芯片名，按表内正则顺序首个命中）
 * 其余类别没有世代概念；字段缺失或表里没有 → null（中性，不猜）。
 */
export function resolveGeneration(category: BuildItemCategory, spec: Record<string, unknown>): GenerationMatch | null {
  if (category === "motherboard") {
    const key = normalizeChipsetKey(spec["chipset"]);
    const row = key ? CHIPSET_BY_KEY.get(key) : undefined;
    return row ? matchOf(row, row.key) : null;
  }
  if (category === "cpu") {
    const key = normalizeSocketKey(spec["socket"]);
    const row = key ? SOCKET_BY_KEY.get(key) : undefined;
    return row ? matchOf(row, row.key) : null;
  }
  if (category === "gpu") {
    const chip = typeof spec["gpuChip"] === "string" ? spec["gpuChip"].trim() : "";
    if (!chip) return null;
    const hit = GPU_SERIES.find((item) => item.regex.test(chip));
    return hit ? matchOf(hit.row, hit.row.key) : null;
  }
  return null;
}

/** 默认候选池是否应剔除（用户点名的 exact/alias 桶不受此约束） */
export function isExcludedByDefault(generation: GenerationMatch | null | undefined): boolean {
  return generation?.status === "legacy" || generation?.status === "out_of_scope";
}

/** 模型说"最新/新一代"之类话术时，对应的候选必须真的是 current；否则这句话就是幻觉 */
const NEWNESS_CLAIM = /最新一代|最新平台|新一代|新平台|最新款|当前最新|最新架构|最新制程|最新发布/;

/**
 * 选件理由的世代声明守卫（纯函数）：候选不是当前世代、理由却在说"最新/新一代"，
 * 就把理由换成确定性的排序说明。接线在选件输出校验处；未接线时此函数无副作用。
 */
export function sanitizeGenerationClaim(input: {
  generation: GenerationMatch | null;
  retrievalReasons: readonly string[];
  reason: string;
}): { reason: string; sanitized: boolean } {
  if (!input.generation || input.generation.status === "current") return { reason: input.reason, sanitized: false };
  if (!NEWNESS_CLAIM.test(input.reason)) return { reason: input.reason, sanitized: false };
  const facts = input.retrievalReasons.filter((item) => item.length > 0).slice(0, 3);
  return { reason: `按规则排序入选（${facts.join("；") || input.generation.reason}）`, sanitized: true };
}

/** 证据超过最大年龄的行（G8 用）；只盯 current——过期的主要是"谁是当前主流" */
export function staleGenerationRows(rows: readonly GenerationRow[], today: string, maxAgeDays = GENERATION_MAX_AGE_DAYS): GenerationRow[] {
  const now = Date.parse(`${today}T00:00:00Z`);
  if (!Number.isFinite(now)) throw new Error(`无效日期：${today}`);
  return rows
    .filter((row) => row.status === "current")
    .filter((row) =>
      row.evidence.every((item) => (now - Date.parse(`${item.capturedAt}T00:00:00Z`)) / 86_400_000 > maxAgeDays),
    );
}

/** 一段可读的"市场现状"：给文档、界面与后续提示词注入用（从表渲染，不手写） */
export function renderGenerationSummary(): string {
  const labels = (status: GenerationStatus, kind: GenerationRow["kind"]): string => {
    const items = GENERATION_TABLE.filter((row) => row.status === status && row.kind === kind).map((row) => row.label.replace(/^(AMD|Intel|NVIDIA GeForce|AMD Radeon)\s+/, ""));
    return items.join(" / ");
  };
  return [
    `世代表 ${GENERATION_TABLE_VERSION}（证据核于 ${D}）`,
    `CPU 插槽：当前 ${labels("current", "socket")}；上一代 ${labels("prior", "socket")}`,
    `主板芯片组：当前 ${labels("current", "chipset")}；上一代 ${labels("prior", "chipset")}`,
    `显卡系列：当前 ${GENERATION_TABLE.filter((r) => r.status === "current" && r.kind === "gpu_series").map((r) => r.label).join(" / ")}；上一代 ${GENERATION_TABLE.filter((r) => r.status === "prior" && r.kind === "gpu_series").map((r) => r.label).join(" / ")}`,
  ].join("\n");
}
