import type { StructuredIntent } from "@/contracts/design";

/**
 * 预算档位表（业务规格 §8「控制预算」在无价格数据时的落地）。
 *
 * 目录没有已审核价格时，预算无法按金额参与排序；这里把预算换算成各类目的**目标档位**
 * （目录 tier 1–10，数据集自带的定序字段），让选件按档位贴近预算。
 * - 档位是经验口径：只决定挑哪一档，不代表任何价格数字，界面统一标注「按预算档位搭配」；
 * - 有已审核价格的候选仍走价格排序（ranking.ts），本表只对没有价格的候选生效；
 * - 电源/散热器在数据集里是字母档位、入库未保留，不参与本表（电源按功率够用选）。
 */

export type TieredCategory = "gpu" | "cpu" | "motherboard" | "ram" | "storage" | "case";

export type BudgetTargets = Record<TieredCategory, number>;

export const TIERED_CATEGORIES: readonly TieredCategory[] = ["gpu", "cpu", "motherboard", "ram", "storage", "case"];

export function isTieredCategory(category: string): category is TieredCategory {
  return (TIERED_CATEGORIES as readonly string[]).includes(category);
}

/** 目标档位之上允许的浮动档数：超出即视为「高出预算」 */
export const TIER_SLACK = 1;

const MIN_TIER = 1;
const MAX_TIER = 10;
/** 处理器与显卡允许的最大档位差：对齐 R-BALANCE-001 的 ≥4 告警线，避免预算过度偏科 */
const MAX_CPU_GPU_TIER_GAP = 3;

/** 整机预算带（元，含下界）→ 目标档位；取最后一个 fromYuan ≤ 预算 的带 */
const BUDGET_BANDS: ReadonlyArray<{ fromYuan: number; tiers: BudgetTargets }> = [
  { fromYuan: 0, tiers: { gpu: 4, cpu: 3, motherboard: 3, ram: 3, storage: 4, case: 4 } },
  { fromYuan: 6000, tiers: { gpu: 5, cpu: 4, motherboard: 4, ram: 4, storage: 5, case: 4 } },
  { fromYuan: 8000, tiers: { gpu: 6, cpu: 5, motherboard: 5, ram: 5, storage: 5, case: 5 } },
  { fromYuan: 10000, tiers: { gpu: 6, cpu: 5, motherboard: 5, ram: 6, storage: 6, case: 5 } },
  { fromYuan: 13000, tiers: { gpu: 8, cpu: 6, motherboard: 6, ram: 6, storage: 6, case: 6 } },
  { fromYuan: 16000, tiers: { gpu: 8, cpu: 7, motherboard: 7, ram: 6, storage: 7, case: 6 } },
  { fromYuan: 20000, tiers: { gpu: 9, cpu: 7, motherboard: 7, ram: 7, storage: 7, case: 6 } },
  { fromYuan: 25000, tiers: { gpu: 9, cpu: 8, motherboard: 8, ram: 7, storage: 8, case: 7 } },
  { fromYuan: 35000, tiers: { gpu: 10, cpu: 9, motherboard: 9, ram: 8, storage: 9, case: 7 } },
];

/** 用途对档位的修正；与 intent.ts 的规则词表同口径，模型给出的自由用途按关键词命中 */
const USE_CASE_RULES: ReadonlyArray<{ test: RegExp; shift: Partial<Record<TieredCategory, number>> }> = [
  { test: /游戏|电竞/i, shift: { gpu: 1 } },
  { test: /办公|文档|网课/i, shift: { gpu: -2 } },
  { test: /开发|编程|代码|虚拟机/i, shift: { cpu: 1, gpu: -1 } },
  { test: /剪辑|视频|premiere|达芬奇|影视/i, shift: { cpu: 1, ram: 1, storage: 1 } },
  { test: /本地部署|大模型|ollama|comfyui|深度学习|炼丹|ai\s*本地/i, shift: { ram: 1 } },
  { test: /ai\s*绘图|绘图|画图|作图|绘画|stable|midjourney/i, shift: { gpu: 1 } },
  { test: /直播|开播/i, shift: { cpu: 1 } },
];

function clampTier(tier: number): number {
  return Math.min(MAX_TIER, Math.max(MIN_TIER, tier));
}

/**
 * 整机预算对显卡档位的硬封顶（单一事实源，防止用途叠加或 TIER_SLACK 浮动把旗舰卡塞进中端/2 万主机）。
 * 3.5 万以内最高 RTX 5080（tier 9），绝不把市场价 ¥30,000+ 的 RTX 5090 / 4090（tier 10）推进 2 万预算方案。
 */
export function gpuTierHardCap(budgetCents: number | null): number | null {
  if (budgetCents === null || budgetCents <= 0) return null;
  const yuan = budgetCents / 100;
  if (yuan < 6000) return 5;
  if (yuan < 9000) return 6;
  if (yuan < 15000) return 8;
  if (yuan < 35000) return 9;
  return 10;
}

/** 预算 + 用途 → 各类目标档位；没有预算返回 null（预算缺失由意图阶段先追问） */
export function budgetTargetTiers(intent: Pick<StructuredIntent, "budgetCents" | "useCases">): BudgetTargets | null {
  if (intent.budgetCents === null || intent.budgetCents <= 0) return null;
  const yuan = intent.budgetCents / 100;
  let band = BUDGET_BANDS[0]!;
  for (const entry of BUDGET_BANDS) {
    if (yuan >= entry.fromYuan) band = entry;
  }
  const tiers: BudgetTargets = { ...band.tiers };
  for (const rule of USE_CASE_RULES) {
    if (!intent.useCases.some((useCase) => rule.test.test(useCase))) continue;
    for (const category of TIERED_CATEGORIES) {
      const shift = rule.shift[category] ?? 0;
      if (shift !== 0) tiers[category] = clampTier(tiers[category]! + shift);
    }
  }
  const hardCap = gpuTierHardCap(intent.budgetCents);
  if (hardCap !== null) tiers.gpu = Math.min(tiers.gpu, hardCap);
  if (tiers.gpu - tiers.cpu > MAX_CPU_GPU_TIER_GAP) tiers.cpu = clampTier(tiers.gpu - MAX_CPU_GPU_TIER_GAP);
  if (tiers.cpu - tiers.gpu > MAX_CPU_GPU_TIER_GAP) tiers.gpu = clampTier(tiers.cpu - MAX_CPU_GPU_TIER_GAP);
  return tiers;
}

/** 某品类的允许档位上限（显卡同时受 gpuTierHardCap 硬封顶约束，杜绝 target=9 + TIER_SLACK=1 放进 5090） */
export function budgetTierCapForCategory(
  category: TieredCategory,
  intent: Pick<StructuredIntent, "budgetCents" | "useCases">,
): number | null {
  const targets = budgetTargetTiers(intent);
  if (!targets) return null;
  const baseCap = Math.min(MAX_TIER, targets[category] + TIER_SLACK);
  if (category === "gpu") {
    const hardCap = gpuTierHardCap(intent.budgetCents);
    if (hardCap !== null) return Math.min(baseCap, hardCap);
  }
  return baseCap;
}

/**
 * 候选是否超出预算口径（与 ranking 的预算项同口径，供约束感知选件排序用）：
 * 有已审核价格时比整机预算；没有价格时比目标档位上限（含显卡硬封顶）；两者都没有就无法判断，按不超处理。
 * 电源/散热器没有数字档位，只按价格判断。
 */
export function isOverBudget(
  candidate: { category: string; priceCents: number | null; spec: Record<string, unknown>; effectiveTier?: number },
  intent: Pick<StructuredIntent, "budgetCents" | "useCases">,
): boolean {
  if (intent.budgetCents === null || intent.budgetCents <= 0) return false;
  if (candidate.priceCents !== null) return candidate.priceCents > intent.budgetCents;
  if (!isTieredCategory(candidate.category)) return false;
  const cap = budgetTierCapForCategory(candidate.category, intent);
  const tier = candidate.spec["tier"] ?? candidate.effectiveTier;
  if (cap === null || typeof tier !== "number" || !Number.isFinite(tier)) return false;
  return tier > cap;
}
