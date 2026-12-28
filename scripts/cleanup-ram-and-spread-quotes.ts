import { and, desc, eq, like } from "drizzle-orm";
import { canonicalProducts, ensureDatabase, priceEvidence } from "../src/infra/db/client";

/**
 * 一次性数据清洗脚本（幂等，默认 dry-run，加 --write 执行）：
 * 1) 归档 hwagent 中虚构/错译/国内电商搜不到/非桌面消费级内存 SKU（仅改 market_status='archived'，绝不删除记录、绝不修改 spec）；
 * 2) 按 append-only 纪律作废 ZOL 商家报价中价差 > 1.45x 的钓鱼低价污染记录（review_status='rejected'），
 *    并同步刷新受影响 SKU 的 canonical_products.ref_price_cents / price_channel / price_updated_at。
 */

const ARCHIVE_RAM_IDS: readonly string[] = [
  // 非消费级台式机条（服务器 ECC / 笔记本 SO-DIMM / 工包 / DDR3）
  "hw-ram-hynix-ecc-reg-d3-1600-8g",
  "hw-ram-hynix-ecc-reg-d4-2666-32g",
  "hw-ram-samsung-ecc-reg-d3-1600-16g",
  "hw-ram-samsung-oem-d4-2666-16",
  "hw-ram-samsung-sodimm-d4-3200-16",
  "hw-ram-samsung-ecc-reg-d4-2400-16g",
  "hw-ram-samsung-ecc-reg-d4-2400-32g",
  "hw-ram-samsung-ecc-reg-d4-2666-64g",
  "hw-ram-samsung-ecc-udimm-d4-3200-16",
  "hw-ram-samsung-ecc-udimm-d5-4800-32",
  "hw-ram-micron-ecc-reg-d4-3200-32g",
  "hw-ram-crucial-sodimm-d5-5600-32",
  "hw-ram-kingston-ecc-reg-d4-2666-16g",
  "hw-ram-kingston-ecc-udimm-d4-3200-32",
  "hw-ram-kingston-impact-d4-3200-32",
  "hw-ram-kingston-fury-impact-d5-5600-32",
  "hw-ram-kingston-valueram-d4-2666-16",
  "hw-ram-kingston-valueram-d4-3200-16",
  // 威刚 XPG 错译/虚构
  "hw-ram-adata-xpg-hunter-d5-6000-cl30-32",
  "hw-ram-adata-xpg-d5-6400-32",
  "hw-ram-adata-xpg-lancer-rgb-d5-6000-cl30-32",
  "hw-ram-adata-xpg-lancer-blade-d5-6000-cl30-32",
  "hw-ram-adata-xpg-mars-d5-6400-cl32-32",
  "hw-ram-adata-xpg-spectrix-d4-3600-32",
  "hw-ram-adata-xpg-spectrix-d5-6000-cl36-32",
  // 宏碁掠夺者虚构/错译系列
  "hw-ram-predator-viper-d5-6000-cl30-32",
  "hw-ram-predator-viper-d5-6400-cl32-32",
  "hw-ram-predator-hermes-d5-6400-cl32-32",
  "hw-ram-predator-hermes-d5-7200-cl34-32",
  "hw-ram-predator-talos-d5-6000-cl30-32",
  // 芝奇错位系列名
  "hw-ram-gskill-flare-x5-6000-32",
  "hw-ram-gskill-flare-x5-6400-cl32-64",
  "hw-ram-gskill-ripjaws-v-d4-3200-32",
  // 其它错译/虚构/重复
  "hw-ram-lexar-thor-d5-6000-cl34-32",
  "hw-ram-crucial-pro-d5-6400-cl32-32",
  "hw-ram-gloway-tiance-d4-3200-8",
];

const ZOL_PLATFORM = "中关村在线·商家报价";
const SPREAD_LIMIT = 1.45;
const REJECT_TAG = "已作废：商家价差超过 1.45x，疑似含引流低价";

function parseRangeFromNote(note: string | null): { lo: number; hi: number; ratio: number } | null {
  if (!note) return null;
  const m = note.match(/区间\s*¥(\d+)\s*-\s*¥(\d+)/);
  if (!m) return null;
  const lo = Number(m[1]);
  const hi = Number(m[2]);
  if (!Number.isFinite(lo) || !Number.isFinite(hi) || lo <= 0) return null;
  return { lo, hi, ratio: hi / lo };
}

function channelForPlatform(platform: string | null): string {
  if (!platform) return "市场参考价";
  if (platform.includes("双源比价")) return "双源比价均价";
  if (platform.includes("天极网")) return "天极网行情";
  if (platform.includes("中关村在线")) return "ZOL商家报价均价";
  return platform;
}

function main(): void {
  const write = process.argv.includes("--write");
  const modeLabel = write ? "WRITE (写入数据库)" : "DRY-RUN (仅预览，不写库)";
  console.log(`\n=== 清理坏名内存 & ZOL 宽价差污染报价 (${modeLabel}) ===\n`);

  const db = ensureDatabase();
  const now = new Date().toISOString();

  // 1) 待归档内存：固定清单 + 全部 hw-ram-teamgroup-*
  const teamgroupRows = db
    .select({
      id: canonicalProducts.id,
      name: canonicalProducts.name,
      marketStatus: canonicalProducts.marketStatus,
    })
    .from(canonicalProducts)
    .where(and(eq(canonicalProducts.category, "ram"), like(canonicalProducts.id, "hw-ram-teamgroup-%")))
    .all();

  const targetRamIdSet = new Set<string>([
    ...ARCHIVE_RAM_IDS,
    ...teamgroupRows.map((row) => row.id),
  ]);

  const ramToArchive = [...targetRamIdSet]
    .map((id) =>
      db
        .select({
          id: canonicalProducts.id,
          nameZh: canonicalProducts.nameZh,
          name: canonicalProducts.name,
          marketStatus: canonicalProducts.marketStatus,
        })
        .from(canonicalProducts)
        .where(eq(canonicalProducts.id, id))
        .get(),
    )
    .filter((row): row is NonNullable<typeof row> => Boolean(row) && row!.marketStatus !== "archived");

  console.log(`[1] 待归档 hwagent 内存: ${ramToArchive.length} 条（总目标 ID: ${targetRamIdSet.size}）`);
  for (const row of ramToArchive) {
    console.log(`  - ${row.id} | ${row.nameZh ?? row.name}`);
  }

  // 2) 待作废的宽价差 ZOL 商家报价
  const zolVerified = db
    .select({
      id: priceEvidence.id,
      canonicalProductId: priceEvidence.canonicalProductId,
      productName: priceEvidence.productName,
      priceCents: priceEvidence.priceCents,
      note: priceEvidence.note,
    })
    .from(priceEvidence)
    .where(and(eq(priceEvidence.reviewStatus, "verified"), eq(priceEvidence.platform, ZOL_PLATFORM)))
    .all();

  const polluted = zolVerified
    .map((row) => ({ row, range: parseRangeFromNote(row.note) }))
    .filter((item): item is { row: (typeof zolVerified)[number]; range: { lo: number; hi: number; ratio: number } } =>
      Boolean(item.range) && item.range!.ratio > SPREAD_LIMIT,
    );

  console.log(`\n[2] 待作废 ZOL 宽价差污染报价 (> ${SPREAD_LIMIT}x): ${polluted.length} 条`);
  for (const { row, range } of polluted) {
    console.log(
      `  - ${row.id.slice(0, 12)} | ${row.canonicalProductId} | ${row.productName} | ¥${Math.round(row.priceCents / 100)} (¥${range.lo}-¥${range.hi}, ${range.ratio.toFixed(2)}x)`,
    );
  }

  // 3) 若某条「双源比价（ZOL商家+天极网）」的 ZOL 基数恰好是本次作废的宽价差报价，也标记作废以便重新对齐天极网
  const pollutedProductIds = new Set(
    polluted.map((item) => item.row.canonicalProductId).filter((id): id is string => Boolean(id)),
  );
  const pollutedDualSource = pollutedProductIds.size === 0
    ? []
    : db
        .select({
          id: priceEvidence.id,
          canonicalProductId: priceEvidence.canonicalProductId,
          productName: priceEvidence.productName,
          priceCents: priceEvidence.priceCents,
          note: priceEvidence.note,
        })
        .from(priceEvidence)
        .where(and(eq(priceEvidence.reviewStatus, "verified"), eq(priceEvidence.platform, "双源比价（ZOL商家+天极网）")))
        .all()
        .filter((row) => row.canonicalProductId && pollutedProductIds.has(row.canonicalProductId));

  console.log(`\n[3] 依赖上述污染 ZOL 基数的双源比价记录: ${pollutedDualSource.length} 条`);
  for (const row of pollutedDualSource) {
    console.log(`  - ${row.id.slice(0, 12)} | ${row.canonicalProductId} | ${row.productName} | ¥${Math.round(row.priceCents / 100)} | ${row.note}`);
  }

  if (!write) {
    console.log("\n（dry-run 结束，未写库；确认清单后加 --write 执行）");
    return;
  }

  // 执行归档
  for (const row of ramToArchive) {
    db.update(canonicalProducts)
      .set({ marketStatus: "archived", updatedAt: now })
      .where(eq(canonicalProducts.id, row.id))
      .run();
  }

  // 执行作废（append-only：只改 review_status 和 note）
  for (const { row } of polluted) {
    const nextNote = row.note?.includes(REJECT_TAG) ? row.note : `${row.note ?? ""}｜${REJECT_TAG}`;
    db.update(priceEvidence)
      .set({ reviewStatus: "rejected", note: nextNote })
      .where(eq(priceEvidence.id, row.id))
      .run();
  }

  for (const row of pollutedDualSource) {
    const dualTag = "已作废：其依赖的 ZOL 商家报价基数因宽价差已作废";
    const nextNote = row.note?.includes(dualTag) ? row.note : `${row.note ?? ""}｜${dualTag}`;
    db.update(priceEvidence)
      .set({ reviewStatus: "rejected", note: nextNote })
      .where(eq(priceEvidence.id, row.id))
      .run();
  }

  // 回写受影响 SKU 的 canonical_products 参考价字段
  let restoredCount = 0;
  let clearedCount = 0;
  for (const productId of pollutedProductIds) {
    const fallback = db
      .select({
        priceCents: priceEvidence.priceCents,
        platform: priceEvidence.platform,
        capturedAt: priceEvidence.capturedAt,
      })
      .from(priceEvidence)
      .where(and(eq(priceEvidence.canonicalProductId, productId), eq(priceEvidence.reviewStatus, "verified")))
      .orderBy(desc(priceEvidence.capturedAt))
      .limit(1)
      .get();

    if (fallback) {
      db.update(canonicalProducts)
        .set({
          refPriceCents: fallback.priceCents,
          priceChannel: channelForPlatform(fallback.platform),
          priceUpdatedAt: fallback.capturedAt,
          updatedAt: now,
        })
        .where(eq(canonicalProducts.id, productId))
        .run();
      restoredCount += 1;
    } else {
      db.update(canonicalProducts)
        .set({
          refPriceCents: null,
          priceChannel: null,
          priceUpdatedAt: null,
          updatedAt: now,
        })
        .where(eq(canonicalProducts.id, productId))
        .run();
      clearedCount += 1;
    }
  }

  console.log(
    `\n完成: 已归档内存 ${ramToArchive.length} 条 | 已作废 ZOL 宽价差 ${polluted.length} 条 | 已作废受污染双源 ${pollutedDualSource.length} 条 | 回退其他有效价 ${restoredCount} 款 | 清空待重同步 ${clearedCount} 款`,
  );
}

main();
