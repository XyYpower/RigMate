import { and, eq, ne } from "drizzle-orm";
import { canonicalProducts, ensureDatabase, priceEvidence } from "../src/infra/db/client";

/**
 * 止损清理：撤回 ZOL 公开列表页的发售价/指导价参考快照（严禁 DELETE，追加式台账改标 rejected），
 * 并清空 canonical_products 上来源于「中关村在线均价」的展示参考价。
 * 绝不触碰 canonical_products.spec 或 quality_status。
 */

function main(): void {
  const db = ensureDatabase();

  const rejectedRes = db
    .update(priceEvidence)
    .set({ reviewStatus: "rejected" })
    .where(
      and(
        eq(priceEvidence.sourceType, "market_quote"),
        eq(priceEvidence.platform, "中关村在线"),
        ne(priceEvidence.reviewStatus, "rejected"),
      ),
    )
    .run();

  const clearedRes = db
    .update(canonicalProducts)
    .set({
      refPriceCents: null,
      priceChannel: null,
      priceUpdatedAt: null,
      updatedAt: new Date().toISOString(),
    })
    .where(eq(canonicalProducts.priceChannel, "中关村在线均价"))
    .run();

  console.log(`已驳回 ZOL 参考报价: ${rejectedRes.changes} 条（保留历史，不删除）`);
  console.log(`已清空 canonical_products 展示参考价: ${clearedRes.changes} 条`);
}

main();
