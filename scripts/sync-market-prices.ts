import { and, desc, eq } from "drizzle-orm";
import { buildItemCategorySchema, type BuildItemCategory } from "../src/domain/build/types";
import { detectAbnormalSwing } from "../src/domain/price/cleaning";
import { canonicalProducts, ensureDatabase, priceEvidence } from "../src/infra/db/client";
import { loadActiveCatalogEntries } from "../src/infra/db/repositories/catalog-repository";
import { addPriceEvidence, reviewPriceEvidence } from "../src/infra/db/repositories/price-evidence-repository";
import {
  fetchZolCatalogList,
  fetchZolMerchantPrices,
  matchZolQuoteToCatalog,
  ZOL_CATEGORY_SLUGS,
} from "../src/infra/price-sync/zol-quotes";

/**
 * ZOL 经销商「商家报价」同步脚本（仅采真实 `price.shtml` 渠道报价，彻底弃用参考价/发售价与过期京东挂价）。
 *
 * 纪律：
 * - 默认 dry-run；加 --write 才写入 price_evidence 与 canonical_products.ref_price_cents；
 * - 写入前必须先执行 npm run db:backup；
 * - 遵守 robots.txt，礼貌间隔（默认 350ms），遇 403/429 立即停止；
 * - 无有效商家报价的 SKU 一律跳过，绝不回退参考价；
 * - 24h 幂等去重 + 超过 40% 异常跳变留待人工复核（unreviewed）。
 */

const ONE_DAY_MS = 24 * 60 * 60 * 1000;
const REGION = "中国大陆";
const PLATFORM = "中关村在线·商家报价";
const PRICE_CHANNEL = "ZOL商家报价均价";

function parseArgs(argv: readonly string[]): {
  write: boolean;
  pages: number;
  delayMs: number;
  maxSkus: number;
  categories: BuildItemCategory[];
} {
  let write = false;
  let pages = 4;
  let delayMs = 350;
  let maxSkus = 160;
  let categoryArg: string | null = null;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "--write") write = true;
    else if (arg === "--pages" && argv[i + 1]) {
      pages = Math.max(1, Number.parseInt(argv[i + 1]!, 10) || 4);
      i += 1;
    } else if (arg === "--delay" && argv[i + 1]) {
      delayMs = Math.max(0, Number.parseInt(argv[i + 1]!, 10) || 350);
      i += 1;
    } else if (arg === "--max-skus" && argv[i + 1]) {
      maxSkus = Math.max(1, Number.parseInt(argv[i + 1]!, 10) || 160);
      i += 1;
    } else if (arg === "--category" && argv[i + 1]) {
      categoryArg = argv[i + 1]!;
      i += 1;
    }
  }

  const allCategories = Object.keys(ZOL_CATEGORY_SLUGS) as BuildItemCategory[];
  const categories = categoryArg ? [buildItemCategorySchema.parse(categoryArg)] : allCategories;
  return { write, pages, delayMs, maxSkus, categories };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const modeLabel = args.write ? "WRITE (写入数据库)" : "DRY-RUN (仅预览，不写库)";
  console.log(`\n=== ZOL 商家报价同步 (${modeLabel}) ===`);
  console.log(
    `口径：仅采 price.shtml 真实商家报价（已彻底剔除参考价/发售价与过期京东挂价）\n品类: ${args.categories.join(", ")} | 每类页数: ${args.pages} | 最多抓取 SKU: ${args.maxSkus} | 间隔: ${args.delayMs}ms\n`,
  );

  const activeEntries = loadActiveCatalogEntries();
  const entriesByCategory = new Map<BuildItemCategory, typeof activeEntries>();
  for (const entry of activeEntries) {
    const bucket = entriesByCategory.get(entry.category);
    if (bucket) bucket.push(entry);
    else entriesByCategory.set(entry.category, [entry]);
  }

  const listRes = await fetchZolCatalogList({
    categories: args.categories,
    pagesPerCategory: args.pages,
    delayMs: Math.max(350, args.delayMs),
    onProgress: ({ category, page, parsed }) => {
      process.stdout.write(`  [发现 ${category}] p${page} -> ${parsed} 条产品\n`);
    },
  });
  console.log(`\n阶段一完成：拉取 ${listRes.fetchedPages} 页，发现 ${listRes.items.length} 条产品，失败页 ${listRes.failedPages.length} 页`);

  // 去重保留每个活跃 SKU 对应的一个 ZOL 产品 ID（优先带明确单价项的，方便日志对比）
  const targetByCanonicalId = new Map<
    string,
    {
      canonicalProductId: string;
      category: BuildItemCategory;
      productName: string;
      zolProductId: string;
      rawName: string;
      listRefPriceCents: number | null;
    }
  >();

  for (const item of listRes.items) {
    const candidates = entriesByCategory.get(item.category) ?? [];
    const matched = matchZolQuoteToCatalog(
      {
        zolProductId: item.zolProductId,
        category: item.category,
        rawName: item.rawName,
        priceCents: item.refPriceCents ?? 100000,
        evidenceUrl: item.evidenceUrl,
      },
      candidates,
    );
    if (!matched) continue;
    const prev = targetByCanonicalId.get(matched.entry.id);
    if (!prev) {
      targetByCanonicalId.set(matched.entry.id, {
        canonicalProductId: matched.entry.id,
        category: matched.entry.category,
        productName: matched.entry.nameZh ?? matched.entry.name,
        zolProductId: item.zolProductId,
        rawName: item.rawName,
        listRefPriceCents: item.refPriceCents,
      });
    }
  }

  // 按品类均衡抽取（防止 CPU 占满配额饿死内存/电源/散热/机箱）
  const grouped = new Map<BuildItemCategory, Array<typeof targetByCanonicalId extends Map<string, infer V> ? V : never>>();
  for (const item of targetByCanonicalId.values()) {
    const bucket = grouped.get(item.category);
    if (bucket) bucket.push(item);
    else grouped.set(item.category, [item]);
  }
  const perCatCap = Math.max(10, Math.ceil(args.maxSkus / Math.max(1, grouped.size)));
  const targets = [...grouped.values()].flatMap((bucket) => bucket.slice(0, perCatCap)).slice(0, args.maxSkus);
  console.log(`匹配到活跃 SKU: ${targetByCanonicalId.size} 款（按品类均衡抓取共 ${targets.length} 款，每类上限 ${perCatCap}）\n`);

  const now = new Date().toISOString();
  const nowMs = Date.parse(now);
  const db = args.write ? ensureDatabase() : null;

  let withMerchant = 0;
  let noMerchant = 0;
  let writtenVerified = 0;
  let flaggedUnreviewed = 0;
  let skippedDuplicate = 0;

  const statsByCat = new Map<BuildItemCategory, { checked: number; hit: number; verified: number }>();

  for (let i = 0; i < targets.length; i += 1) {
    const target = targets[i]!;
    if (i > 0 && args.delayMs > 0) await sleep(args.delayMs);
    const catStat = statsByCat.get(target.category) ?? { checked: 0, hit: 0, verified: 0 };
    catStat.checked += 1;
    statsByCat.set(target.category, catStat);

    const res = await fetchZolMerchantPrices(target.zolProductId, target.category, { delayMs: args.delayMs });
    if (!res.ok) {
      console.log(`  [${target.category}] ${target.productName} -> 请求失败: ${res.error}`);
      if (res.blocked) {
        console.log("\n检测到 403/429，立即停止抓取，不做重试或绕过。");
        break;
      }
      continue;
    }

    if (!res.data) {
      noMerchant += 1;
      continue;
    }

    const summary = res.data;
    // 防钓鱼低价/错挂引流价：若商家报价中位数连参考价的 35% 都不到或高于 180%，降为待人工复核
    const refRatio =
      target.listRefPriceCents && target.listRefPriceCents > 0
        ? summary.medianPriceCents / target.listRefPriceCents
        : null;
    const suspectBait = refRatio !== null && (refRatio < 0.35 || refRatio > 1.8);

    withMerchant += 1;
    catStat.hit += 1;
    const medYuan = Math.round(summary.medianPriceCents / 100);
    const minYuan = Math.round(summary.minPriceCents / 100);
    const maxYuan = Math.round(summary.maxPriceCents / 100);
    const refLabel = target.listRefPriceCents ? `参考价(弃用) ¥${Math.round(target.listRefPriceCents / 100)}` : "无参考价";
    const flagSuffix = summary.highSpread
      ? ` [商家价差过大(${summary.spreadRatio.toFixed(2)}x)，仅入待审]`
      : suspectBait
        ? " [疑似引流/异常，仅入待审]"
        : "";
    console.log(
      `  [${target.category}] ${target.productName} | ${refLabel} -> 商家报价 ¥${medYuan} (${summary.sampleCount}家, ¥${minYuan}-¥${maxYuan})${flagSuffix}`,
    );

    if (!args.write || !db) continue;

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
          eq(priceEvidence.canonicalProductId, target.canonicalProductId),
          eq(priceEvidence.reviewStatus, "verified"),
          eq(priceEvidence.region, REGION),
        ),
      )
      .orderBy(desc(priceEvidence.capturedAt))
      .limit(1)
      .get();

    if (
      latestVerified &&
      latestVerified.sourceType === "market_quote" &&
      latestVerified.priceCents === summary.medianPriceCents &&
      nowMs - Date.parse(latestVerified.capturedAt) < ONE_DAY_MS
    ) {
      skippedDuplicate += 1;
      continue;
    }

    const swing = detectAbnormalSwing(summary.medianPriceCents, latestVerified?.priceCents ?? null, 0.4);
    const needsManualReview = swing.flagged || suspectBait || summary.highSpread;
    const note = summary.highSpread
      ? `ZOL 经销商报价中位数（${summary.sampleCount} 家样本，区间 ¥${minYuan}-¥${maxYuan}）｜商家价差过大（${summary.spreadRatio.toFixed(2)}x，疑似含引流低价），待人工复核`
      : suspectBait
        ? `ZOL 经销商报价中位数（${summary.sampleCount} 家样本，区间 ¥${minYuan}-¥${maxYuan}）｜相对参考价偏离异常（${((refRatio ?? 0) * 100).toFixed(0)}%），待人工复核`
        : swing.flagged
          ? `ZOL 经销商报价中位数（${summary.sampleCount} 家样本，区间 ¥${minYuan}-¥${maxYuan}；已剔除发售价/参考价）｜异常跳变 ${((swing.changeRatio ?? 0) * 100).toFixed(1)}%，待人工复核`
          : `ZOL 经销商报价中位数（${summary.sampleCount} 家样本，区间 ¥${minYuan}-¥${maxYuan}；已剔除发售价/参考价）`;

    const record = addPriceEvidence({
      category: target.category,
      productName: target.productName,
      priceCents: summary.medianPriceCents,
      priceBasis: "渠道商家报价均价",
      sourceType: "market_quote",
      platform: PLATFORM,
      condition: "全新",
      canonicalProductId: target.canonicalProductId,
      region: REGION,
      evidenceUrl: summary.evidenceUrl,
      note,
      capturedAt: now,
    });

    if (needsManualReview) {
      flaggedUnreviewed += 1;
      continue;
    }

    reviewPriceEvidence(record.id, "verified");
    db.update(canonicalProducts)
      .set({
        refPriceCents: summary.medianPriceCents,
        priceChannel: PRICE_CHANNEL,
        priceUpdatedAt: now,
        updatedAt: now,
      })
      .where(eq(canonicalProducts.id, target.canonicalProductId))
      .run();
    writtenVerified += 1;
    catStat.verified += 1;
  }

  console.log("\n=== 分品类商家报价汇总 ===");
  for (const [cat, s] of statsByCat) {
    console.log(`  [${cat}] 核查 ${s.checked} -> 有商家报价 ${s.hit}` + (args.write ? ` | 已入库 ${s.verified}` : ""));
  }
  console.log(
    `\n总计: 有商家报价 ${withMerchant} | 无商家报价(跳过) ${noMerchant}` +
      (args.write
        ? ` | 已审核入库 ${writtenVerified} | 跳变待审 ${flaggedUnreviewed} | 24h去重 ${skippedDuplicate}`
        : "（dry-run，加 --write 正式入库）"),
  );
}

main().catch((error) => {
  console.error("ZOL 商家报价同步失败:", error);
  process.exit(1);
});
