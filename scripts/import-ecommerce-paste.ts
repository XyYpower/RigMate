import { readFileSync } from "node:fs";
import { and, desc, eq } from "drizzle-orm";
import { buildItemCategorySchema, type BuildItemCategory } from "../src/domain/build/types";
import { detectAbnormalSwing } from "../src/domain/price/cleaning";
import { aggregateEcommercePaste } from "../src/domain/price/ecommerce-paste";
import { canonicalProducts, ensureDatabase, priceEvidence } from "../src/infra/db/client";
import { loadActiveCatalogEntries } from "../src/infra/db/repositories/catalog-repository";
import { addPriceEvidence, reviewPriceEvidence } from "../src/infra/db/repositories/price-evidence-repository";
import { matchZolQuoteToCatalog } from "../src/infra/price-sync/zol-quotes";

/**
 * 命令行导入京东 / 拼多多 / 淘宝搜索页复制文本，自动清洗去噪取截尾中位数均价。
 *
 * 用法：
 *   npm run prices:paste -- --file jd-9800x3d.txt --platform 京东 --category cpu
 *   npm run prices:paste -- --file jd-9800x3d.txt --platform 京东 --category cpu --target-id hw-amd-9800x3d --write
 */

const ONE_DAY_MS = 24 * 60 * 60 * 1000;
const REGION = "中国大陆";

function parseArgs(argv: readonly string[]): {
  file: string | null;
  platform: "京东" | "拼多多" | "淘宝";
  category: BuildItemCategory;
  targetCanonicalId?: string;
  condition: "全新" | "散片";
  write: boolean;
} {
  let file: string | null = null;
  let platform: "京东" | "拼多多" | "淘宝" = "京东";
  let category: BuildItemCategory = "cpu";
  let targetCanonicalId: string | undefined;
  let condition: "全新" | "散片" = "全新";
  let write = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "--write") write = true;
    else if (arg === "--file" && argv[i + 1]) {
      file = argv[i + 1]!;
      i += 1;
    } else if (arg === "--platform" && argv[i + 1]) {
      const val = argv[i + 1]!;
      if (val === "京东" || val === "拼多多" || val === "淘宝") platform = val;
      i += 1;
    } else if (arg === "--category" && argv[i + 1]) {
      category = buildItemCategorySchema.parse(argv[i + 1]);
      i += 1;
    } else if (arg === "--target-id" && argv[i + 1]) {
      targetCanonicalId = argv[i + 1]!;
      i += 1;
    } else if (arg === "--condition" && argv[i + 1]) {
      if (argv[i + 1] === "散片" || argv[i + 1] === "全新") condition = argv[i + 1] as "全新" | "散片";
      i += 1;
    }
  }
  return { file, platform, category, targetCanonicalId, condition, write };
}

function main(): void {
  const args = parseArgs(process.argv.slice(2));
  const rawText = args.file ? readFileSync(args.file, "utf8") : readFileSync(0, "utf8");
  const catalogEntries = loadActiveCatalogEntries();

  const res = aggregateEcommercePaste({
    rawText,
    category: args.category,
    catalogEntries,
    targetCanonicalId: args.targetCanonicalId,
    matcher: (listing, entries) =>
      matchZolQuoteToCatalog(
        {
          zolProductId: "paste",
          category: args.category,
          rawName: listing.title,
          priceCents: listing.priceCents,
          evidenceUrl: "https://item.jd.com/",
        },
        entries,
      )?.entry ?? null,
  });

  console.log(
    `\n=== 电商搜索页粘贴清洗 (${args.platform} · ${args.category} · ${args.write ? "WRITE" : "DRY-RUN"}) ===`,
  );
  console.log(`提取有效行: ${res.extractedCount} | 剔除噪音/套装: ${res.rejectedCount} | 未匹配 SKU: ${res.unmatchedCount}`);
  for (const m of res.matches) {
    console.log(
      `  ${m.productName} ==> ¥${Math.round(m.medianPriceCents / 100)} (样本 ${m.sampleCount}, 区间 ¥${Math.round(m.minPriceCents / 100)}-¥${Math.round(m.maxPriceCents / 100)})`,
    );
  }

  if (!args.write) {
    console.log("\n（dry-run 未写入数据库，确认均价无误后加 --write 执行）\n");
    return;
  }

  const now = new Date().toISOString();
  const nowMs = Date.parse(now);
  const db = ensureDatabase();
  const priceChannel = `${args.platform}均价`;
  let verified = 0;
  let flagged = 0;
  let skipped = 0;

  for (const match of res.matches) {
    const latestVerified = db
      .select({
        id: priceEvidence.id,
        priceCents: priceEvidence.priceCents,
        capturedAt: priceEvidence.capturedAt,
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
      skipped += 1;
      continue;
    }

    const minYuan = Math.round(match.minPriceCents / 100);
    const maxYuan = Math.round(match.maxPriceCents / 100);
    const swing = detectAbnormalSwing(match.medianPriceCents, latestVerified?.priceCents ?? null, 0.4);
    const note = swing.flagged
      ? `${args.platform}搜索页清洗均价（${match.sampleCount} 条样本，区间 ¥${minYuan}-¥${maxYuan}）｜异常跳变 ${((swing.changeRatio ?? 0) * 100).toFixed(1)}%，待人工复核`
      : `${args.platform}搜索页清洗均价（${match.sampleCount} 条样本，区间 ¥${minYuan}-¥${maxYuan}）`;

    const record = addPriceEvidence({
      category: match.category,
      productName: match.productName,
      priceCents: match.medianPriceCents,
      priceBasis: "电商到手均价",
      sourceType: "user_submission",
      platform: args.platform,
      condition: args.condition,
      canonicalProductId: match.canonicalProductId,
      region: REGION,
      note,
      capturedAt: now,
    });

    if (swing.flagged) {
      flagged += 1;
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
    verified += 1;
  }

  console.log(`\n写入完成: 已审核入库 ${verified} | 跳变待审 ${flagged} | 24h去重 ${skipped}\n`);
}

main();
