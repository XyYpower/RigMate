import { and, desc, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { buildItemCategorySchema } from "@/domain/build/types";
import { detectAbnormalSwing } from "@/domain/price/cleaning";
import { aggregateEcommercePaste } from "@/domain/price/ecommerce-paste";
import { canonicalProducts, ensureDatabase, priceEvidence } from "@/infra/db/client";
import { loadActiveCatalogEntries } from "@/infra/db/repositories/catalog-repository";
import { addPriceEvidence, reviewPriceEvidence } from "@/infra/db/repositories/price-evidence-repository";
import { matchZolQuoteToCatalog } from "@/infra/price-sync/zol-quotes";

const ONE_DAY_MS = 24 * 60 * 60 * 1000;
const REGION = "中国大陆";

const requestSchema = z.object({
  action: z.enum(["preview", "commit"]),
  platform: z.enum(["京东", "拼多多", "淘宝"]),
  category: buildItemCategorySchema,
  rawText: z.string().min(1).max(200_000),
  targetCanonicalId: z.string().trim().min(1).max(120).optional(),
  condition: z.enum(["全新", "散片"]).default("全新"),
});

/**
 * 电商搜索页粘贴清洗取均价 API：
 * - action="preview"：清洗京东/拼多多/淘宝搜索页复制文本，返回截尾中位数预览；
 * - action="commit"：写入 price_evidence（24h 去重 + 40% 异常跳变守卫），
 *   通过守卫的自动标记 verified 并同步 canonical_products.ref_price_cents。
 */
export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "请求体不是合法 JSON。" }, { status: 400 });
  }
  const parsed = requestSchema.safeParse(body);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return NextResponse.json(
      { error: `参数不合法：${first?.path.join(".")} ${first?.message}` },
      { status: 400 },
    );
  }

  const { action, platform, category, rawText, targetCanonicalId, condition } = parsed.data;
  const catalogEntries = loadActiveCatalogEntries();

  const result = aggregateEcommercePaste({
    rawText,
    category,
    catalogEntries,
    targetCanonicalId,
    matcher: (listing, entries) =>
      matchZolQuoteToCatalog(
        {
          zolProductId: "paste",
          category,
          rawName: listing.title,
          priceCents: listing.priceCents,
          evidenceUrl: "https://item.jd.com/",
        },
        entries,
      )?.entry ?? null,
  });

  if (action === "preview") {
    return NextResponse.json(result);
  }

  const now = new Date().toISOString();
  const nowMs = Date.parse(now);
  const db = ensureDatabase();
  const priceChannel = `${platform}均价`;

  let committedVerified = 0;
  let flaggedUnreviewed = 0;
  let skippedDuplicate = 0;

  for (const match of result.matches) {
    const latestVerified = db
      .select({
        id: priceEvidence.id,
        priceCents: priceEvidence.priceCents,
        capturedAt: priceEvidence.capturedAt,
        sourceType: priceEvidence.sourceType,
      })
      .from(priceEvidence)
      .where(
        and(
          eq(priceEvidence.canonicalProductId, match.canonicalProductId),
          eq(priceEvidence.reviewStatus, "verified"),
          eq(priceEvidence.region, REGION),
        ),
      )
      .orderBy(desc(priceEvidence.capturedAt))
      .limit(1)
      .get();

    if (
      latestVerified &&
      latestVerified.priceCents === match.medianPriceCents &&
      nowMs - Date.parse(latestVerified.capturedAt) < ONE_DAY_MS
    ) {
      skippedDuplicate += 1;
      continue;
    }

    const minYuan = Math.round(match.minPriceCents / 100);
    const maxYuan = Math.round(match.maxPriceCents / 100);
    const swing = detectAbnormalSwing(match.medianPriceCents, latestVerified?.priceCents ?? null, 0.4);
    const note = swing.flagged
      ? `${platform}搜索页清洗均价（${match.sampleCount} 条样本，区间 ¥${minYuan}-¥${maxYuan}）｜异常跳变 ${((swing.changeRatio ?? 0) * 100).toFixed(1)}%，待人工复核`
      : `${platform}搜索页清洗均价（${match.sampleCount} 条样本，区间 ¥${minYuan}-¥${maxYuan}）`;

    const record = addPriceEvidence({
      category: match.category,
      productName: match.productName,
      priceCents: match.medianPriceCents,
      priceBasis: "电商到手均价",
      sourceType: "user_submission",
      platform,
      condition,
      canonicalProductId: match.canonicalProductId,
      region: REGION,
      note,
      capturedAt: now,
    });

    if (swing.flagged) {
      flaggedUnreviewed += 1;
      continue;
    }

    reviewPriceEvidence(record.id, "verified");
    db.update(canonicalProducts)
      .set({
        refPriceCents: match.medianPriceCents,
        priceChannel,
        priceUpdatedAt: now,
        updatedAt: now,
      })
      .where(eq(canonicalProducts.id, match.canonicalProductId))
      .run();
    committedVerified += 1;
  }

  return NextResponse.json({
    ...result,
    committedVerified,
    flaggedUnreviewed,
    skippedDuplicate,
  });
}
