import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { REQUIRED_FIELDS_BY_CATEGORY } from "../src/domain/catalog/audit";
import { selectMainstreamCatalog } from "../src/domain/catalog/mainstream";
import { arrayKeyOf, HWAGENT_FILES, ssdArrayOf } from "../src/infra/catalog-import/hwagent/map";
import {
  entriesToEcommerceCsv,
  parseEcommerceCsv,
  type ParsedEcommerceRow,
} from "../src/infra/catalog-import/ecommerce-csv";
import {
  archiveCatalogBySource,
  getCatalogSnapshot,
  loadActiveCatalogEntries,
  updateCatalogEcommerceMeta,
  upsertCatalogEntries,
  writeCatalogMerge,
} from "../src/infra/db/repositories/catalog-repository";
import { recordCatalogImportRun } from "../src/infra/db/repositories/catalog-import-repository";
import {
  addPriceEvidence,
  listPriceEvidence,
  reviewPriceEvidence,
} from "../src/infra/db/repositories/price-evidence-repository";
import { closeDatabase, ensureDatabase } from "../src/infra/db/client";

/**
 * 电商风精选目录维护 CLI：
 *   npm run catalog:export-curated                       → 导出活跃精选 SKU 到 data/catalog/curated-ecommerce.csv
 *   npm run catalog:import-curated                       → dry-run 校验 CSV
 *   npm run catalog:import-curated -- --db               → 写入 canonical_products，并把参考价同步为 curated_market 价格证据
 *   npx tsx scripts/curated-catalog.ts --archive-buildcores --db → 将 buildcores 的 partial 冷数据标记为 archived
 */

const DEFAULT_CSV_PATH = resolve("data/catalog/curated-ecommerce.csv");
const DEFAULT_MAINSTREAM_CSV_PATH = resolve("data/catalog/mainstream-300.csv");
const HWAGENT_RAW_DIR = resolve("data/catalog/hwagent");
const CATEGORY_REGION = "中国大陆";

function loadHwagentReleaseYears(): Map<string, number> {
  const map = new Map<string, number>();
  for (const file of HWAGENT_FILES) {
    const filePath = join(HWAGENT_RAW_DIR, file);
    if (!existsSync(filePath)) continue;
    const data = JSON.parse(readFileSync(filePath, "utf8")) as Record<string, unknown>;
    const { key } = arrayKeyOf(file);
    const records: unknown[] = [
      ...(Array.isArray(data[key]) ? (data[key] as unknown[]) : []),
      ...(file === "ram_ssd_full.json" ? ssdArrayOf(data) : []),
    ];
    for (const item of records) {
      const rec = item as Record<string, unknown>;
      const id = typeof rec.id === "string" ? rec.id : "";
      const year = typeof rec.release_year === "number" && Number.isFinite(rec.release_year) ? Math.round(rec.release_year) : null;
      if (id && year !== null) map.set(`hw-${id}`, year);
    }
  }
  return map;
}

function hasAllRequiredFields(category: ParsedEcommerceRow["category"], spec: Record<string, unknown>): boolean {
  const required = REQUIRED_FIELDS_BY_CATEGORY[category];
  return required.every((field) => spec[field] !== undefined && spec[field] !== null);
}

function getCsvPathArg(): string {
  const idx = process.argv.indexOf("--file");
  if (idx >= 0 && process.argv[idx + 1]) return resolve(process.argv[idx + 1]!);
  return DEFAULT_CSV_PATH;
}

function syncPriceEvidence(row: ParsedEcommerceRow): boolean {
  if (row.refPriceCents === null || row.refPriceCents <= 0) return false;
  const existing = listPriceEvidence({
    canonicalProductId: row.id,
    reviewStatus: "verified",
    limit: 1,
  });
  if (existing[0] && existing[0].priceCents === row.refPriceCents) return false;

  const capturedAt = row.priceUpdatedAt
    ? new Date(row.priceUpdatedAt.includes("T") ? row.priceUpdatedAt : `${row.priceUpdatedAt}T00:00:00.000Z`).toISOString()
    : new Date().toISOString();
  const created = addPriceEvidence({
    category: row.category,
    productName: row.name,
    priceCents: row.refPriceCents,
    priceBasis: "参考价",
    sourceType: "curated_market",
    platform: row.priceChannel ?? "精选电商目录",
    canonicalProductId: row.id,
    region: CATEGORY_REGION,
    evidenceUrl: row.refUrl ?? undefined,
    note: "由 curated-ecommerce.csv 维护的参考行情",
    capturedAt,
  });
  reviewPriceEvidence(created.id, "verified");
  return true;
}

function runExport(csvPath: string): void {
  ensureDatabase();
  const entries = loadActiveCatalogEntries();
  mkdirSync(dirname(csvPath), { recursive: true });
  writeFileSync(csvPath, entriesToEcommerceCsv(entries), "utf8");
  console.log(`已导出 ${entries.length} 条活跃精选 SKU → ${csvPath}`);
}

function runExportMainstream(csvPath: string): void {
  ensureDatabase();
  const entries = loadActiveCatalogEntries();
  const releaseYears = loadHwagentReleaseYears();
  const selected = selectMainstreamCatalog(entries, releaseYears);
  mkdirSync(dirname(csvPath), { recursive: true });
  writeFileSync(csvPath, entriesToEcommerceCsv(selected), "utf8");
  const counts = new Map<string, number>();
  for (const entry of selected) counts.set(entry.category, (counts.get(entry.category) ?? 0) + 1);
  console.log(
    `已导出 ${selected.length} 条现代主流精简 SKU → ${csvPath}（` +
      [...counts.entries()].map(([k, v]) => `${k}=${v}`).join(" ") +
      "）",
  );
}

function runArchiveBuildcores(writeDb: boolean): void {
  ensureDatabase();
  if (!writeDb) {
    console.log("（dry-run，未写库；加 --db 把 buildcores 的 partial 行标记为 archived）");
    return;
  }
  const archived = archiveCatalogBySource("buildcores");
  console.log(`已归档 buildcores partial 冷数据：${archived} 条（market_status = archived）`);
}

function runImport(csvPath: string, writeDb: boolean): void {
  if (!existsSync(csvPath)) {
    console.error(`找不到 CSV 文件：${csvPath}`);
    process.exitCode = 1;
    return;
  }
  const parsed = parseEcommerceCsv(readFileSync(csvPath, "utf8"));
  if (!parsed.ok) {
    console.error(`CSV 校验失败，共 ${parsed.errors.length} 行有问题（整包拒绝）：`);
    for (const err of parsed.errors.slice(0, 30)) {
      console.error(`  第 ${err.rowNumber} 行：${err.messages.join("；")}`);
    }
    process.exitCode = 1;
    return;
  }
  console.log(`CSV 校验通过：共 ${parsed.rows.length} 条。`);
  if (!writeDb) {
    console.log("（dry-run，未写库；加 --db 写入 canonical_products 与参考价证据）");
    return;
  }

  ensureDatabase();
  let inserted = 0;
  let updated = 0;
  let pricesAdded = 0;
  const versionStamp = new Date().toISOString().slice(0, 10);

  for (const row of parsed.rows) {
    const existing = getCatalogSnapshot(row.id);
    if (!existing) {
      const qualityStatus = hasAllRequiredFields(row.category, row.spec) ? "supported" : "partial";
      const res = upsertCatalogEntries([
        {
          id: row.id,
          category: row.category,
          name: row.name,
          nameZh: row.nameZh,
          aliases: row.aliases,
          spec: row.spec,
          refUrl: row.refUrl ?? undefined,
          manufacturer: row.manufacturer,
          color: row.color,
          tags: row.tags,
          marketStatus: row.marketStatus,
          refPriceCents: row.refPriceCents,
          priceChannel: row.priceChannel,
          priceUpdatedAt: row.priceUpdatedAt,
          source: "curated",
          qualityStatus,
          sourceVersion: versionStamp,
        },
      ]);
      inserted += res.inserted;
    } else {
      // 已存在条目：保留原有非空 spec 字段，CSV 中明确提供的有效字段覆盖更新
      const nextSpec = { ...existing.spec, ...row.spec };
      const nextQuality =
        existing.qualityStatus === "verified" || existing.qualityStatus === "rejected"
          ? existing.qualityStatus
          : hasAllRequiredFields(existing.category, nextSpec)
            ? "supported"
            : existing.qualityStatus;
      writeCatalogMerge(row.id, nextSpec, nextQuality, existing.sourceVersion ?? versionStamp);
      updateCatalogEcommerceMeta(row.id, {
        name: row.name,
        nameZh: row.nameZh,
        aliases: row.aliases,
        manufacturer: row.manufacturer,
        refUrl: row.refUrl,
        color: row.color,
        tags: row.tags,
        marketStatus: row.marketStatus,
        refPriceCents: row.refPriceCents,
        priceChannel: row.priceChannel,
        priceUpdatedAt: row.priceUpdatedAt,
      });
      updated += 1;
    }

    if (syncPriceEvidence(row)) pricesAdded += 1;
  }

  recordCatalogImportRun({
    upstreamCommit: `curated-${versionStamp}`,
    upstreamUrl: null,
    license: "项目自建精选目录",
    sourcePath: csvPath,
    filesRead: 1,
    importedCount: inserted,
    skippedCount: updated,
    errorCount: 0,
    errors: [],
  });
  console.log(`DB 同步完成：新增 ${inserted} 条，更新 ${updated} 条，新增参考价快照 ${pricesAdded} 条。`);
}

function main(): void {
  const args = process.argv.slice(2);
  const writeDb = args.includes("--db");
  const csvPath = getCsvPathArg();

  if (args.includes("--archive-buildcores")) {
    runArchiveBuildcores(writeDb);
  } else if (args.includes("--export-mainstream")) {
    const idx = args.indexOf("--file");
    runExportMainstream(idx >= 0 && args[idx + 1] ? resolve(args[idx + 1]!) : DEFAULT_MAINSTREAM_CSV_PATH);
  } else if (args.includes("--export")) {
    runExport(csvPath);
  } else {
    runImport(csvPath, writeDb);
  }
  closeDatabase();
}

main();
