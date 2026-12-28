import type { BuildItemCategory } from "@/domain/build/types";

/**
 * 市场均价清洗与新鲜度计算（纯函数）。
 *
 * 原则：
 * - 宁缺毋滥：超出品类合理区间、多样本异常离群值、突增突降超过阈值的报价不得自动进入方案；
 * - 新鲜度分层：≤ 7 天为 fresh（新鲜），8–30 天为 aging（需购买前复核），> 30 天为 stale（默认剔除回退档位）。
 */

export const PRICE_FRESH_DAYS = 7;
export const PRICE_MAX_AGE_DAYS = 30;
const DAY_MS = 86_400_000;

export type PriceFreshness = "fresh" | "aging" | "stale";

/** 各品类合理零售价区间（人民币元），用于过滤误解析、定金、配件套装与错位报价 */
export const PRICE_SANITY_BOUNDS_YUAN: Record<BuildItemCategory, { min: number; max: number }> = {
  cpu: { min: 150, max: 15000 },
  motherboard: { min: 250, max: 12000 },
  gpu: { min: 600, max: 45000 },
  ram: { min: 80, max: 8000 },
  storage: { min: 100, max: 10000 },
  psu: { min: 150, max: 6000 },
  cooler: { min: 40, max: 4000 },
  case: { min: 80, max: 6000 },
};

/** 校验价格（分）是否落在该品类合理零售区间 */
export function isSaneCategoryPrice(category: BuildItemCategory, priceCents: number): boolean {
  if (!Number.isInteger(priceCents) || !Number.isFinite(priceCents) || priceCents <= 0) {
    return false;
  }
  const bounds = PRICE_SANITY_BOUNDS_YUAN[category];
  if (!bounds) return false;
  const yuan = priceCents / 100;
  return yuan >= bounds.min && yuan <= bounds.max;
}

/**
 * 截尾中位数（分）：多样本聚合成稳健市场均价参考。
 * - 样本数 ≥ 5 时剔除 1 个最低和 1 个最高离群值再取中位数；
 * - 样本数 < 5 时直接取中位数；
 * - 无有效正整数样本返回 null。
 */
export function trimmedMedianCents(pricesCents: readonly number[]): number | null {
  const valid = pricesCents
    .filter((value) => Number.isFinite(value) && Number.isInteger(value) && value > 0)
    .sort((a, b) => a - b);
  if (valid.length === 0) return null;
  const trimmed = valid.length >= 5 ? valid.slice(1, -1) : valid;
  const mid = Math.floor(trimmed.length / 2);
  if (trimmed.length % 2 === 1) {
    return trimmed[mid]!;
  }
  return Math.round((trimmed[mid - 1]! + trimmed[mid]!) / 2);
}

/** 检测相对上次已审核均价是否发生异常跳变（默认 > 40% 标记待人工复核） */
export function detectAbnormalSwing(
  nextCents: number,
  prevCents: number | null | undefined,
  maxRatio = 0.4,
): { flagged: boolean; changeRatio: number | null } {
  if (
    prevCents === null ||
    prevCents === undefined ||
    !Number.isFinite(prevCents) ||
    prevCents <= 0 ||
    !Number.isFinite(nextCents) ||
    nextCents <= 0
  ) {
    return { flagged: false, changeRatio: null };
  }
  const changeRatio = Math.abs(nextCents - prevCents) / prevCents;
  return { flagged: changeRatio > maxRatio, changeRatio };
}

/** 计算价格快照的新鲜度分层与距今天数 */
export function priceFreshnessOf(
  capturedAt: string,
  now: string = new Date().toISOString(),
): { status: PriceFreshness; ageDays: number } {
  const capturedMs = Date.parse(capturedAt);
  const nowMs = Date.parse(now);
  if (!Number.isFinite(capturedMs) || !Number.isFinite(nowMs)) {
    return { status: "stale", ageDays: Number.POSITIVE_INFINITY };
  }
  const ageDays = Math.max(0, (nowMs - capturedMs) / DAY_MS);
  if (ageDays <= PRICE_FRESH_DAYS) {
    return { status: "fresh", ageDays };
  }
  if (ageDays <= PRICE_MAX_AGE_DAYS) {
    return { status: "aging", ageDays };
  }
  return { status: "stale", ageDays };
}
