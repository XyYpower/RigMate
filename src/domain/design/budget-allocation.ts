import type { BuildItemCategory } from "@/domain/build/types";
import type { StructuredIntent } from "@/contracts/design";

/**
 * 整机预算按品类分配（有真实参考价时的预算锚点）。
 *
 * 与 budget-tiers.ts 的分工：
 * - 有 verified/curated 价格时，用本模块按用途分配品类预算 + compose.ts 做 8 件合价守卫；
 * - 没有任何价格时，回退 budget-tiers.ts 按目录档位定档。
 * - 用户已有核心硬件（excludedCategories）时，把这部分预算按剩余权重比例重新分配。
 */

const ALL_CATEGORIES: readonly BuildItemCategory[] = [
  "gpu",
  "cpu",
  "motherboard",
  "ram",
  "storage",
  "psu",
  "cooler",
  "case",
];

type WeightMap = Record<BuildItemCategory, number>;

const BASE_WEIGHTS: WeightMap = {
  gpu: 0.36,
  cpu: 0.2,
  motherboard: 0.12,
  ram: 0.08,
  storage: 0.08,
  psu: 0.07,
  cooler: 0.04,
  case: 0.05,
};

const USE_CASE_WEIGHTS: ReadonlyArray<{ test: RegExp; weights: WeightMap }> = [
  {
    test: /游戏|电竞/i,
    weights: { gpu: 0.44, cpu: 0.18, motherboard: 0.11, ram: 0.07, storage: 0.06, psu: 0.06, cooler: 0.04, case: 0.04 },
  },
  {
    test: /ai|绘图|画图|作图|绘画|stable|midjourney|大模型/i,
    weights: { gpu: 0.46, cpu: 0.16, motherboard: 0.1, ram: 0.09, storage: 0.06, psu: 0.06, cooler: 0.03, case: 0.04 },
  },
  {
    test: /剪辑|视频|premiere|达芬奇|影视|建模|渲染/i,
    weights: { gpu: 0.3, cpu: 0.24, motherboard: 0.11, ram: 0.12, storage: 0.09, psu: 0.06, cooler: 0.04, case: 0.04 },
  },
  {
    test: /开发|编程|代码|虚拟机/i,
    weights: { gpu: 0.2, cpu: 0.28, motherboard: 0.13, ram: 0.14, storage: 0.1, psu: 0.06, cooler: 0.05, case: 0.04 },
  },
  {
    test: /办公|文档|网课/i,
    weights: { gpu: 0.14, cpu: 0.28, motherboard: 0.15, ram: 0.12, storage: 0.12, psu: 0.08, cooler: 0.05, case: 0.06 },
  },
];

function weightsForUseCases(useCases: readonly string[]): WeightMap {
  if (useCases.length === 0) return { ...BASE_WEIGHTS };
  const matched = USE_CASE_WEIGHTS.filter((rule) => useCases.some((item) => rule.test.test(item)));
  if (matched.length === 0) return { ...BASE_WEIGHTS };
  const out: WeightMap = {
    gpu: 0,
    cpu: 0,
    motherboard: 0,
    ram: 0,
    storage: 0,
    psu: 0,
    cooler: 0,
    case: 0,
  };
  for (const rule of matched) {
    for (const category of ALL_CATEGORIES) {
      out[category] += rule.weights[category] / matched.length;
    }
  }
  return out;
}

/**
 * 整机预算（分）+ 用途 + 已有硬件类别 → 需要购买的各类别目标预算（分）。
 * 排除已拥有的类别后，剩余类别的目标预算总和等于 budgetCents（误差仅来自四舍五入）。
 */
export function allocateCategoryBudgets(
  intent: Pick<StructuredIntent, "budgetCents" | "useCases">,
  excludedCategories: readonly BuildItemCategory[] = [],
): Partial<Record<BuildItemCategory, number>> | null {
  if (intent.budgetCents === null || intent.budgetCents <= 0) return null;
  const excluded = new Set(excludedCategories);
  const active = ALL_CATEGORIES.filter((category) => !excluded.has(category));
  if (active.length === 0) return {};

  const weights = weightsForUseCases(intent.useCases);
  const activeWeightSum = active.reduce((sum, category) => sum + weights[category], 0);
  if (activeWeightSum <= 0) return {};

  const out: Partial<Record<BuildItemCategory, number>> = {};
  for (const category of active) {
    out[category] = Math.round((intent.budgetCents * weights[category]) / activeWeightSum);
  }
  return out;
}
