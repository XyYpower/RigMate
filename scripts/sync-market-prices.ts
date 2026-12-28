import { and, desc, eq } from "drizzle-orm";
import { buildItemCategorySchema, type BuildItemCategory } from "../src/domain/build/types";
import { detectAbnormalSwing } from "../src/domain/price/cleaning";
import { canonicalProducts, ensureDatabase, priceEvidence } from "../src/infra/db/client";
import { loadActiveCatalogEntries } from "../src/infra/db/repositories/catalog-repository";
import { addPriceEvidence, reviewPriceEvidence } from "../src/infra/db/repositories/price-evidence-repository";
import {
  aggregateMatchedQuotes,
  fetchZolQuotes,
  matchZolQuoteToCatalog,
  ZOL_CATEGORY_SLUGS,
  type ZolSkuMatch,
} from "../src/infra/price-sync/zol-quotes";

/**
 * 【仅参考，非真实成交价】中关村在线公开列表行情同步脚本。
 *
 * 注意：实测 ZOL 列表价常停留在发布期官方指导价/发售价（例如 9800X3D 仍标 ¥3799），
 * 不能直接代表京东/拼多多真实下单到手价。因此本脚本现改为默认只写入 unreviewed 待人工复核；
 * 如需强行审核生效须显式传 --force-verify。真实电商价请优先使用：
 *   - 拼多多多多进宝官方免费 API：npm run prices:sync-pdd
 *   - 京东/拼多多/淘宝搜索页粘贴清洗：/evidence 或 npm run prices:paste
 *
 * 纪律：
 * - 写入前必须先执行 npm run db:backup；
 * - 价格证据与规格字段严格隔离，绝不修改 canonical_products.spec 或 quality_status；
 * - 24 小时内相同 SKU 相同价格的快照不重复插入（幂等）。
 */

const ONE_DAY_MS = 24 * 60 * 60 * 1000;
const REGION = "中国大陆";
const PLATFORM = "中关村在线";
const PRICE_CHANNEL = "中关村在线均价";

function parseArgs(argv: readonly string[]): {
  write: boolean;
  forceVerify: boolean;
  pages: number;
  delayMs: number;
  categories: BuildItemCategory[];
} {
  let write = false;
  let forceVerify = false;
  let pages = 6;
  let delayMs = 500;
  let categoryArg: string | null = null;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "--write") {
      write = true;
    } else if (arg === "--force-verify") {
      forceVerify = true;
    } else if (arg === "--pages" && argv[i + 1]) {
      pages = Math.max(1, Number.parseInt(argv[i + 1]!, 10) || 6);
      i += 1;
    } else if (arg === "--delay" && argv[i + 1]) {
      delayMs = Math.max(0, Number.parseInt(argv[i + 1]!, 10) || 500);
      i += 1;
    } else if (arg === "--category" && argv[i + 1]) {
      categoryArg = argv[i + 1]!;
      i += 1;
    }
  }

  const allCategories = Object.keys(ZOL_CATEGORY_SLUGS) as BuildItemCategory[];
  const categories = categoryArg
    ? [buildItemCategorySchema.parse(categoryArg)]
    : allCategories;

  return { write, forceVerify, pages, delayMs, categories };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const modeLabel = args.write
    ? args.forceVerify
      ? "WRITE + FORCE-VERIFY (强制审核入库)"
      : "WRITE (仅入 unreviewed，不污染已审核预算)"
    : "DRY-RUN (仅预览，不写库)";
  console.log(`\n=== ZOL 参考价同步 (${modeLabel}) ===`);
  console.log("提示：ZOL 列表价常为发售价而非真实电商到手价；真实电商价请用 prices:sync-pdd 或 prices:paste。");
  console.log(`品类: ${args.categories.join(", ")} | 每类页数: ${args.pages} | 礼貌间隔: ${args.delayMs}ms\n`);

  const activeEntries = loadActiveCatalogEntries();
  const entriesByCategory = new Map<BuildItemCategory, typeof activeEntries>();
  for (const entry of activeEntries) {
    const bucket = entriesByCategory.get(entry.category);
    if (bucket) bucket.push(entry);
    else entriesByCategory.set(entry.category, [entry]);
  }
  console.log(`已加载活跃目录 SKU: ${activeEntries.length} 条\n`);

  const fetched = await fetchZolQuotes({
    categories: args.categories,
    pagesPerCategory: args.pages,
    delayMs: args.delayMs,
    onProgress: ({ category, page, parsed }) => {
      process.stdout.write(`  [${category}] p${page} -> ${parsed} 条单SKU报价\n`);
    },
  });

  console.log(
    `\n拉取完成: ${fetched.fetchedPages} 页 | 原始条目 ${fetched.rawItemCount} 条 | 清洗后有效单SKU报价 ${fetched.quotes.length} 条 | 失败页 ${fetched.failedPages.length} 页`,
  );
  if (fetched.failedPages.length > 0) {
    console.log("失败页明细:");
    for (const item of fetched.failedPages) console.log(`  - ${item}`);
  }

  const matchesByCategory = new Map<BuildItemCategory, ZolSkuMatch[]>();
  const quotesByCategory = new Map<BuildItemCategory, number>();
  for (const quote of fetched.quotes) {
    quotesByCategory.set(quote.category, (quotesByCategory.get(quote.category) ?? 0) + 1);
    const candidates = entriesByCategory.get(quote.category) ?? [];
    const matched = matchZolQuoteToCatalog(quote, candidates);
    if (!matched) continue;
    const bucket = matchesByCategory.get(quote.category);
    if (bucket) bucket.push(matched);
    else matchesByCategory.set(quote.category, [matched]);
  }

  const now = new Date().toISOString();
  const nowMs = Date.parse(now);
  const db = args.write ? ensureDatabase() : null;

  let totalMatchedSkus = 0;
  let totalWrittenVerified = 0;
  let totalFlaggedUnreviewed = 0;
  let totalSkippedDuplicate = 0;

  console.log("\n=== 分品类匹配与清洗报告 ===");
  for (const category of args.categories) {
    const validQuotes = quotesByCategory.get(category) ?? 0;
    const matches = matchesByCategory.get(category) ?? [];
    const aggregated = aggregateMatchedQuotes(matches);
    totalMatchedSkus += aggregated.length;

    let writtenVerified = 0;
    let flaggedUnreviewed = 0;
    let skippedDuplicate = 0;

    if (args.write && db) {
      for (const agg of aggregated) {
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
              eq(priceEvidence.canonicalProductId, agg.canonicalProductId),
              eq(priceEvidence.reviewStatus, "verified"),
              eq(priceEvidence.region, REGION),
            ),
          )
          .orderBy(desc(priceEvidence.capturedAt))
          .limit(1)
          .get();

        // 幂等保护：24 小时内同 SKU 同价格的已审核市场均价不重复追加
        if (
          latestVerified &&
          latestVerified.sourceType === "market_quote" &&
          latestVerified.priceCents === agg.medianPriceCents &&
          nowMs - Date.parse(latestVerified.capturedAt) < ONE_DAY_MS
        ) {
          skippedDuplicate += 1;
          continue;
        }

        const swing = detectAbnormalSwing(agg.medianPriceCents, latestVerified?.priceCents ?? null, 0.4);
        const note = swing.flagged
          ? `ZOL 公开行情均价同步（${agg.sampleCount} 条样本）｜异常跳变 ${((swing.changeRatio ?? 0) * 100).toFixed(1)}%，待人工复核`
          : `ZOL 公开行情均价同步（${agg.sampleCount} 条样本）`;

        const record = addPriceEvidence({
          category: agg.category,
          productName: agg.productName,
          priceCents: agg.medianPriceCents,
          priceBasis: "市场均价参考",
          sourceType: "market_quote",
          platform: PLATFORM,
          condition: "全新",
          canonicalProductId: agg.canonicalProductId,
          region: REGION,
          evidenceUrl: agg.representativeUrl,
          note,
          capturedAt: now,
        });

        if (!args.forceVerify || swing.flagged) {
          flaggedUnreviewed += 1;
          continue;
        }

        reviewPriceEvidence(record.id, "verified");
        db.update(canonicalProducts)
          .set({
            refPriceCents: agg.medianPriceCents,
            priceChannel: PRICE_CHANNEL,
            priceUpdatedAt: now,
            updatedAt: now,
          })
          .where(eq(canonicalProducts.id, agg.canonicalProductId))
          .run();
        writtenVerified += 1;
      }
    }

    totalWrittenVerified += writtenVerified;
    totalFlaggedUnreviewed += flaggedUnreviewed;
    totalSkippedDuplicate += skippedDuplicate;

    console.log(
      `\n[${category}] 有效报价 ${validQuotes} -> 命中 SKU ${aggregated.length}` +
        (args.write
          ? ` | 已审核入库 ${writtenVerified} | 跳变待审 ${flaggedUnreviewed} | 24h去重 ${skippedDuplicate}`
          : ""),
    );
    for (const sample of aggregated.slice(0, 6)) {
      console.log(
        `    ${sample.rawNames[0]}  ==>  ${sample.productName} | ¥${Math.round(sample.medianPriceCents / 100)} (${sample.sampleCount}条)`,
      );
    }
  }

  console.log("\n=== 汇总 ===");
  console.log(
    `命中活跃 SKU 总计: ${totalMatchedSkus}` +
      (args.write
        ? ` | 已审核入库: ${totalWrittenVerified} | 跳变待审: ${totalFlaggedUnreviewed} | 24h去重跳过: ${totalSkippedDuplicate}`
        : "（dry-run，未写入数据库；确认样本无误后加 --write 执行）"),
  );
}

main().catch((error) => {
  console.error("市场均价同步失败:", error);
  process.exit(1);
});
