import { and, desc, eq } from "drizzle-orm";
import { buildItemCategorySchema, type BuildItemCategory } from "../src/domain/build/types";
import { detectAbnormalSwing, PRICE_FRESH_DAYS, priceFreshnessOf } from "../src/domain/price/cleaning";
import { crossCompareMarketQuotes, type MarketSourceQuote } from "../src/domain/price/cross-compare";
import { canonicalProducts, ensureDatabase, priceEvidence } from "../src/infra/db/client";
import { loadActiveCatalogEntries } from "../src/infra/db/repositories/catalog-repository";
import { addPriceEvidence, reviewPriceEvidence } from "../src/infra/db/repositories/price-evidence-repository";
import { fetchYeskyQuotes, YESKY_CATEGORY_SLUGS } from "../src/infra/price-sync/yesky-quotes";
import { aggregateMatchedQuotes, matchZolQuoteToCatalog, type ZolSkuMatch } from "../src/infra/price-sync/zol-quotes";

/**
 * 双源第三方行情交叉比价同步（ZOL 真实商家报价 × 天极网产品库）。
 *
 * 规则：
 * - 两源都有且偏差 ≤35% → 标记「双源比价均价」并取中位数审核生效；
 * - 两源都有但偏差 >35% → 标记「双源分歧」留待人工复核（不覆盖现有已审核商家价）；
 * - 仅天极网有 → 过 40% 异常跳变守卫后作为「天极网行情」补充（覆盖 SSD/内存/电源/散热/机箱缺口）。
 */

const ONE_DAY_MS = 24 * 60 * 60 * 1000;
const REGION = "中国大陆";
const ZOL_PLATFORM = "中关村在线·商家报价";

function parseArgs(argv: readonly string[]): {
  write: boolean;
  pages: number;
  delayMs: number;
  categories: BuildItemCategory[];
} {
  let write = false;
  let pages = 5;
  let delayMs = 450;
  let categoryArg: string | null = null;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "--write") write = true;
    else if (arg === "--pages" && argv[i + 1]) {
      pages = Math.max(1, Number.parseInt(argv[i + 1]!, 10) || 5);
      i += 1;
    } else if (arg === "--delay" && argv[i + 1]) {
      delayMs = Math.max(0, Number.parseInt(argv[i + 1]!, 10) || 450);
      i += 1;
    } else if (arg === "--category" && argv[i + 1]) {
      categoryArg = argv[i + 1]!;
      i += 1;
    }
  }

  const allCategories = Object.keys(YESKY_CATEGORY_SLUGS) as BuildItemCategory[];
  const categories = categoryArg ? [buildItemCategorySchema.parse(categoryArg)] : allCategories;
  return { write, pages, delayMs, categories };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const modeLabel = args.write ? "WRITE (写入数据库)" : "DRY-RUN (仅预览，不写库)";
  console.log(`\n=== 双源交叉比价同步：ZOL商家报价 × 天极网 (${modeLabel}) ===`);
  console.log(`品类: ${args.categories.join(", ")} | 天极网每类页数: ${args.pages} | 间隔: ${args.delayMs}ms\n`);

  const now = new Date().toISOString();
  const nowMs = Date.parse(now);
  const db = ensureDatabase();

  // 1) 加载现有 7 天内已审核 ZOL 商家报价，用于交叉比价
  const zolRows = db
    .select({
      canonicalProductId: priceEvidence.canonicalProductId,
      priceCents: priceEvidence.priceCents,
      capturedAt: priceEvidence.capturedAt,
      evidenceUrl: priceEvidence.evidenceUrl,
    })
    .from(priceEvidence)
    .where(
      and(
        eq(priceEvidence.reviewStatus, "verified"),
        eq(priceEvidence.region, REGION),
        eq(priceEvidence.platform, ZOL_PLATFORM),
      ),
    )
    .orderBy(desc(priceEvidence.capturedAt))
    .all();

  const zolByCanonicalId = new Map<string, { priceCents: number; evidenceUrl?: string }>();
  for (const row of zolRows) {
    if (!row.canonicalProductId || zolByCanonicalId.has(row.canonicalProductId)) continue;
    if (priceFreshnessOf(row.capturedAt, now).ageDays > PRICE_FRESH_DAYS) continue;
    zolByCanonicalId.set(row.canonicalProductId, {
      priceCents: row.priceCents,
      evidenceUrl: row.evidenceUrl ?? undefined,
    });
  }
  console.log(`已加载 7 天内 ZOL 商家报价基准: ${zolByCanonicalId.size} 款\n`);

  // 2) 拉取天极网报价并严格匹配活跃目录
  const activeEntries = loadActiveCatalogEntries();
  const entriesByCategory = new Map<BuildItemCategory, typeof activeEntries>();
  for (const entry of activeEntries) {
    const bucket = entriesByCategory.get(entry.category);
    if (bucket) bucket.push(entry);
    else entriesByCategory.set(entry.category, [entry]);
  }

  const fetched = await fetchYeskyQuotes({
    categories: args.categories,
    pagesPerCategory: args.pages,
    delayMs: args.delayMs,
    onProgress: ({ category, page, parsed }) => {
      process.stdout.write(`  [天极网 ${category}] p${page} -> ${parsed} 条单SKU报价\n`);
    },
  });
  console.log(`\n天极网拉取完成: ${fetched.fetchedPages} 页 | 有效报价 ${fetched.quotes.length} 条 | 失败页 ${fetched.failedPages.length} 页`);

  const matches: ZolSkuMatch[] = [];
  for (const quote of fetched.quotes) {
    const candidates = entriesByCategory.get(quote.category) ?? [];
    const matched = matchZolQuoteToCatalog(quote, candidates);
    if (matched) matches.push(matched);
  }
  const aggregated = aggregateMatchedQuotes(matches);
  console.log(`天极网严格命中活跃 SKU: ${aggregated.length} 款\n`);

  let consensusCount = 0;
  let divergentCount = 0;
  let singleCount = 0;
  let writtenVerified = 0;
  let flaggedUnreviewed = 0;
  let skippedDuplicate = 0;

  for (const agg of aggregated) {
    const zol = zolByCanonicalId.get(agg.canonicalProductId);
    const sources: MarketSourceQuote[] = [
      ...(zol
        ? [{ source: "ZOL商家报价", priceCents: zol.priceCents, sampleCount: 1, evidenceUrl: zol.evidenceUrl }]
        : []),
      {
        source: "天极网",
        priceCents: agg.medianPriceCents,
        sampleCount: agg.sampleCount,
        evidenceUrl: agg.representativeUrl,
      },
    ];

    const compared = crossCompareMarketQuotes(sources, 0.35);
    if (!compared) continue;

    const yeskyYuan = Math.round(agg.medianPriceCents / 100);
    const fusedYuan = Math.round(compared.priceCents / 100);
    const spreadPct = compared.spreadRatio !== null ? `${(compared.spreadRatio * 100).toFixed(1)}%` : "-";

    if (compared.status === "consensus") {
      consensusCount += 1;
      console.log(
        `  [双源一致] [${agg.category}] ${agg.productName} | ZOL ¥${Math.round((zol?.priceCents ?? 0) / 100)} + 天极网 ¥${yeskyYuan} -> 融合均价 ¥${fusedYuan} (偏差 ${spreadPct})`,
      );
    } else if (compared.status === "divergent") {
      divergentCount += 1;
      console.log(
        `  [双源分歧->待审] [${agg.category}] ${agg.productName} | ZOL ¥${Math.round((zol?.priceCents ?? 0) / 100)} vs 天极网 ¥${yeskyYuan} (偏差 ${spreadPct})`,
      );
    } else {
      singleCount += 1;
      console.log(`  [天极网补充] [${agg.category}] ${agg.productName} | ¥${yeskyYuan} (${agg.sampleCount}条)`);
    }

    if (!args.write) continue;

    const latestVerified = db
      .select({
        id: priceEvidence.id,
        priceCents: priceEvidence.priceCents,
        capturedAt: priceEvidence.capturedAt,
        platform: priceEvidence.platform,
      })
      .from(priceEvidence)
      .where(
        and(
          eq(priceEvidence.canonicalProductId, agg.canonicalProductId),
          eq(priceEvidence.reviewStatus, "verified"),
          eq(priceEvidence.region, REGION),
        ),
      )
      .orderBy(desc(priceEvidence.capturedAt))
      .limit(1)
      .get();

    if (
      latestVerified &&
      latestVerified.priceCents === compared.priceCents &&
      nowMs - Date.parse(latestVerified.capturedAt) < ONE_DAY_MS
    ) {
      skippedDuplicate += 1;
      continue;
    }

    if (compared.status === "consensus") {
      const record = addPriceEvidence({
        category: agg.category,
        productName: agg.productName,
        priceCents: compared.priceCents,
        priceBasis: "双源交叉均价",
        sourceType: "market_quote",
        platform: "双源比价（ZOL商家+天极网）",
        condition: "全新",
        canonicalProductId: agg.canonicalProductId,
        region: REGION,
        evidenceUrl: agg.representativeUrl,
        note: `ZOL商家报价 ¥${Math.round((zol?.priceCents ?? 0) / 100)} + 天极网 ¥${yeskyYuan}（偏差 ${spreadPct}，已交叉验证）`,
        capturedAt: now,
      });
      reviewPriceEvidence(record.id, "verified");
      db.update(canonicalProducts)
        .set({
          refPriceCents: compared.priceCents,
          priceChannel: "双源比价均价",
          priceUpdatedAt: now,
          updatedAt: now,
        })
        .where(eq(canonicalProducts.id, agg.canonicalProductId))
        .run();
      writtenVerified += 1;
    } else if (compared.status === "divergent") {
      addPriceEvidence({
        category: agg.category,
        productName: agg.productName,
        priceCents: agg.medianPriceCents,
        priceBasis: "第三方行情均价",
        sourceType: "market_quote",
        platform: "天极网",
        condition: "全新",
        canonicalProductId: agg.canonicalProductId,
        region: REGION,
        evidenceUrl: agg.representativeUrl,
        note: `双源分歧待复核：ZOL商家报价 ¥${Math.round((zol?.priceCents ?? 0) / 100)} vs 天极网 ¥${yeskyYuan}（偏差 ${spreadPct}）`,
        capturedAt: now,
      });
      flaggedUnreviewed += 1;
    } else {
      const swing = detectAbnormalSwing(agg.medianPriceCents, latestVerified?.priceCents ?? null, 0.4);
      const record = addPriceEvidence({
        category: agg.category,
        productName: agg.productName,
        priceCents: agg.medianPriceCents,
        priceBasis: "第三方行情均价",
        sourceType: "market_quote",
        platform: "天极网",
        condition: "全新",
        canonicalProductId: agg.canonicalProductId,
        region: REGION,
        evidenceUrl: agg.representativeUrl,
        note: swing.flagged
          ? `天极网公开行情（${agg.sampleCount} 条样本）｜异常跳变 ${((swing.changeRatio ?? 0) * 100).toFixed(1)}%，待人工复核`
          : `天极网公开行情（${agg.sampleCount} 条样本，待 ZOL/电商二次比对）`,
        capturedAt: now,
      });
      if (swing.flagged) {
        flaggedUnreviewed += 1;
        continue;
      }
      reviewPriceEvidence(record.id, "verified");
      db.update(canonicalProducts)
        .set({
          refPriceCents: agg.medianPriceCents,
          priceChannel: "天极网行情",
          priceUpdatedAt: now,
          updatedAt: now,
        })
        .where(eq(canonicalProducts.id, agg.canonicalProductId))
        .run();
      writtenVerified += 1;
    }
  }

  console.log("\n=== 汇总 ===");
  console.log(
    `双源一致: ${consensusCount} | 双源分歧(待审): ${divergentCount} | 天极网补充: ${singleCount}` +
      (args.write
        ? ` | 已审核入库: ${writtenVerified} | 留待人工: ${flaggedUnreviewed} | 24h去重: ${skippedDuplicate}`
        : "（dry-run，加 --write 写入数据库）"),
  );
}

main().catch((error) => {
  console.error("双源比价同步失败:", error);
  process.exit(1);
});
