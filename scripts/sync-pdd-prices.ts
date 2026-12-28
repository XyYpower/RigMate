import { and, desc, eq } from "drizzle-orm";
import { buildItemCategorySchema, type BuildItemCategory } from "../src/domain/build/types";
import { cnBrandMarketScore } from "../src/domain/catalog/brands";
import { selectMainstreamCatalog } from "../src/domain/catalog/mainstream";
import { detectAbnormalSwing } from "../src/domain/price/cleaning";
import { canonicalProducts, ensureDatabase, priceEvidence } from "../src/infra/db/client";
import { loadActiveCatalogEntries } from "../src/infra/db/repositories/catalog-repository";
import { addPriceEvidence, reviewPriceEvidence } from "../src/infra/db/repositories/price-evidence-repository";
import { cleanPddOffersForSku, searchPddDdkGoods } from "../src/infra/price-sync/pdd-client";

/**
 * 拼多多官方多多进宝（pdd.ddk.goods.search）真实券后均价同步脚本。
 *
 * 默认 dry-run；加 --write 写入 price_evidence 并同步 canonical_products.ref_price_cents。
 * 用法：
 *   npm run prices:sync-pdd
 *   npm run prices:sync-pdd -- --category cpu --limit 40 --write
 */

const ONE_DAY_MS = 24 * 60 * 60 * 1000;
const REGION = "中国大陆";
const PLATFORM = "拼多多";
const PRICE_CHANNEL = "拼多多券后均价";

function loadEnvSafe(file: string): void {
  try {
    process.loadEnvFile(file);
  } catch {
    // 文件不存在时静默忽略
  }
}

function parseArgs(argv: readonly string[]): {
  write: boolean;
  category: BuildItemCategory | null;
  limit: number;
  delayMs: number;
} {
  let write = false;
  let category: BuildItemCategory | null = null;
  let limit = 80;
  let delayMs = 400;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "--write") write = true;
    else if (arg === "--category" && argv[i + 1]) {
      category = buildItemCategorySchema.parse(argv[i + 1]);
      i += 1;
    } else if (arg === "--limit" && argv[i + 1]) {
      limit = Math.max(1, Number.parseInt(argv[i + 1]!, 10) || 80);
      i += 1;
    } else if (arg === "--delay" && argv[i + 1]) {
      delayMs = Math.max(0, Number.parseInt(argv[i + 1]!, 10) || 400);
      i += 1;
    }
  }
  return { write, category, limit, delayMs };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main(): Promise<void> {
  loadEnvSafe(".env");
  loadEnvSafe(".env.local");

  const clientId = process.env.PDD_CLIENT_ID?.trim();
  const clientSecret = process.env.PDD_CLIENT_SECRET?.trim();
  const pid = process.env.PDD_PID?.trim();

  if (!clientId || !clientSecret) {
    console.log("\n未检测到拼多多多多进宝凭证（PDD_CLIENT_ID / PDD_CLIENT_SECRET）。");
    console.log("免费官方申请步骤（个人开发者 ¥0 调用费）：");
    console.log("  1. 打开 https://open.pinduoduo.com 注册账号，完成个人实名并选择「多多进宝推手」角色");
    console.log("  2. 打开 https://jinbao.pinduoduo.com 登录绑定推广位（可填 PDD_PID，也可暂空）");
    console.log("  3. 在开放平台创建应用，免费申请 `pdd.ddk.goods.search` 接口权限");
    console.log("  4. 将以下变量写入 `.env.local`（勿提交 Git）：");
    console.log("       PDD_CLIENT_ID=你的client_id");
    console.log("       PDD_CLIENT_SECRET=你的client_secret");
    console.log("       PDD_PID=你的推广位pid（可选）");
    console.log("\n等待审核期间，可直接使用 `/evidence` 页面的「电商搜索页粘贴取均价」功能，零审核立即可用。\n");
    return;
  }

  const args = parseArgs(process.argv.slice(2));
  const modeLabel = args.write ? "WRITE (写入数据库)" : "DRY-RUN (仅预览，不写库)";
  console.log(`\n=== 拼多多券后均价同步 (${modeLabel}) ===`);

  const active = loadActiveCatalogEntries();
  const mainstream = selectMainstreamCatalog(active);
  const filtered = mainstream
    .filter((entry) => (!args.category || entry.category === args.category))
    .sort((a, b) => {
      const sa = cnBrandMarketScore(a.category, a.manufacturer, a.nameZh ?? a.name).score;
      const sb = cnBrandMarketScore(b.category, b.manufacturer, b.nameZh ?? b.name).score;
      const pa = typeof a.spec["perfScore"] === "number" ? a.spec["perfScore"] : 0;
      const pb = typeof b.spec["perfScore"] === "number" ? b.spec["perfScore"] : 0;
      return sb - sa || pb - pa || a.id.localeCompare(b.id);
    })
    .slice(0, args.limit);

  console.log(`待同步主流活跃 SKU: ${filtered.length} 条 | 间隔: ${args.delayMs}ms\n`);

  const now = new Date().toISOString();
  const nowMs = Date.parse(now);
  const db = args.write ? ensureDatabase() : null;

  let hitCount = 0;
  let writtenVerified = 0;
  let flaggedUnreviewed = 0;
  let skippedDuplicate = 0;

  for (let i = 0; i < filtered.length; i += 1) {
    const entry = filtered[i]!;
    if (i > 0 && args.delayMs > 0) await sleep(args.delayMs);
    const keyword = (entry.nameZh ?? entry.name).replace(/（[^）]*）|\([^)]*\)/g, "").trim().slice(0, 48);

    const res = await searchPddDdkGoods({
      config: { clientId, clientSecret, pid },
      keyword,
      pageSize: 30,
      sortType: 6,
    });
    if (!res.ok) {
      console.log(`  [${entry.category}] ${keyword} -> 失败: ${res.errorCode ?? ""} ${res.errorMessage}`);
      continue;
    }

    const cleaned = cleanPddOffersForSku(entry.category, entry, res.offers);
    if (!cleaned) continue;

    hitCount += 1;
    const medianYuan = Math.round(cleaned.medianPriceCents / 100);
    const minYuan = Math.round(cleaned.minPriceCents / 100);
    const maxYuan = Math.round(cleaned.maxPriceCents / 100);
    console.log(
      `  [${entry.category}] ${entry.nameZh ?? entry.name} ==> ¥${medianYuan} (样本 ${cleaned.sampleCount}, 区间 ¥${minYuan}-¥${maxYuan}, 过滤 ${cleaned.rejectedCount})`,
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
          eq(priceEvidence.canonicalProductId, entry.id),
          eq(priceEvidence.reviewStatus, "verified"),
          eq(priceEvidence.region, REGION),
        ),
      )
      .orderBy(desc(priceEvidence.capturedAt))
      .limit(1)
      .get();

    if (
      latestVerified &&
      latestVerified.sourceType === "platform_api" &&
      latestVerified.priceCents === cleaned.medianPriceCents &&
      nowMs - Date.parse(latestVerified.capturedAt) < ONE_DAY_MS
    ) {
      skippedDuplicate += 1;
      continue;
    }

    const swing = detectAbnormalSwing(cleaned.medianPriceCents, latestVerified?.priceCents ?? null, 0.4);
    const note = swing.flagged
      ? `多多进宝券后均价（${cleaned.sampleCount} 条样本，区间 ¥${minYuan}-¥${maxYuan}）｜异常跳变 ${((swing.changeRatio ?? 0) * 100).toFixed(1)}%，待人工复核`
      : `多多进宝券后均价（${cleaned.sampleCount} 条样本，区间 ¥${minYuan}-¥${maxYuan}）`;

    const record = addPriceEvidence({
      category: entry.category,
      productName: entry.nameZh ?? entry.name,
      priceCents: cleaned.medianPriceCents,
      priceBasis: "券后均价",
      sourceType: "platform_api",
      platform: PLATFORM,
      condition: "全新",
      canonicalProductId: entry.id,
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
        refPriceCents: cleaned.medianPriceCents,
        priceChannel: PRICE_CHANNEL,
        priceUpdatedAt: now,
        updatedAt: now,
      })
      .where(eq(canonicalProducts.id, entry.id))
      .run();
    writtenVerified += 1;
  }

  console.log("\n=== 汇总 ===");
  console.log(
    `命中 SKU: ${hitCount}/${filtered.length}` +
      (args.write
        ? ` | 已审核入库: ${writtenVerified} | 跳变待审: ${flaggedUnreviewed} | 24h去重: ${skippedDuplicate}`
        : "（dry-run，加 --write 写入数据库）"),
  );
}

main().catch((error) => {
  console.error("拼多多均价同步失败:", error);
  process.exit(1);
});
