import type { VerifiedPriceFact } from "@/domain/catalog/ranking";
import { PRICE_MAX_AGE_DAYS, priceFreshnessOf } from "@/domain/price/cleaning";
import { listVerifiedPriceEvidence } from "@/infra/db/repositories/price-evidence-repository";

/**
 * 方案价格上下文（内核恢复计划 Task C）。
 *
 * 纪律：
 * - 只有 review_status = verified 的价格能进入正式方案的估算区间；
 * - unreviewed / rejected 价格不参与任何预算结论；
 * - 地区必须匹配（缺省按"中国大陆"），跨地区价格不得混入；
 * - 超过新鲜度上限（默认 30 天）的过期快照不进入预算上下文，自动回退档位控制；
 * - 同一产品多条已审核价格时取最新快照（追加式台账：旧价格永远保留但不覆盖新结论），
 *   其证据行 id 一并透出以便回溯。
 */
export function loadPriceContext(
  options: { region?: string | null; maxAgeDays?: number; now?: string } = {},
): Map<string, VerifiedPriceFact> {
  const region = options.region?.trim() || "中国大陆";
  const maxAgeDays = options.maxAgeDays ?? PRICE_MAX_AGE_DAYS;
  const now = options.now ?? new Date().toISOString();
  const context = new Map<string, VerifiedPriceFact>();
  for (const row of listVerifiedPriceEvidence({ region })) {
    if (!row.canonicalProductId) continue;
    const { status, ageDays } = priceFreshnessOf(row.capturedAt, now);
    if (ageDays > maxAgeDays) continue;
    const existing = context.get(row.canonicalProductId);
    // 列表按 capturedAt 倒序返回：首条即最新快照；同产品其余证据 id 合并透出
    if (!existing) {
      context.set(row.canonicalProductId, {
        canonicalProductId: row.canonicalProductId,
        priceCents: row.priceCents,
        evidenceIds: [row.id],
        capturedAt: row.capturedAt,
        freshness: status === "fresh" ? "fresh" : "aging",
      });
      continue;
    }
    existing.evidenceIds.push(row.id);
  }
  return context;
}
