import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { BuildItemCategory } from "../src/domain/build/types";
import { extractTier12BuildcoresEntry, type Tier12ExpandedEntry } from "../src/infra/catalog-import/tier12-expand";
import { closeDatabase, ensureDatabase } from "../src/infra/db/client";
import { recordCatalogImportRun } from "../src/infra/db/repositories/catalog-import-repository";
import { resetCatalogDbCacheForTests } from "../src/infra/db/repositories/catalog-repository";

/**
 * 一二线品牌现代消费级 SKU 扩容 CLI（离线读取本地 BuildCores OpenDB）：
 *   npm run catalog:expand-tier12          → dry-run 统计八大类与品牌覆盖
 *   npm run catalog:expand-tier12 -- --db  → 事务批量升格/入库（supported + active，不碰 verified/rejected）
 */

const CATEGORY_DIRS: ReadonlyArray<{ category: BuildItemCategory; dir: string }> = [
  { category: "cpu", dir: "CPU" },
  { category: "motherboard", dir: "Motherboard" },
  { category: "gpu", dir: "GPU" },
  { category: "ram", dir: "RAM" },
  { category: "storage", dir: "Storage" },
  { category: "psu", dir: "PSU" },
  { category: "cooler", dir: "CPUCooler" },
  { category: "case", dir: "PCCase" },
];

const sourceRoot = resolve("data/buildcores-open-db");
const openDbRoot = join(sourceRoot, "open-db");
const writeDb = process.argv.includes("--db");

function resolveCommit(): string {
  try {
    return execFileSync("git", ["-C", sourceRoot, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  } catch {
    return "local-snapshot";
  }
}

function scanAll(): { items: Tier12ExpandedEntry[]; filesRead: number } {
  if (!existsSync(openDbRoot)) {
    throw new Error(`找不到 BuildCores OpenDB 目录：${openDbRoot}`);
  }
  const items: Tier12ExpandedEntry[] = [];
  let filesRead = 0;
  for (const { category, dir } of CATEGORY_DIRS) {
    const dirPath = join(openDbRoot, dir);
    if (!existsSync(dirPath)) continue;
    const files = readdirSync(dirPath).filter((name) => name.endsWith(".json"));
    for (const file of files) {
      filesRead += 1;
      try {
        const raw = JSON.parse(readFileSync(join(dirPath, file), "utf8")) as unknown;
        const entry = extractTier12BuildcoresEntry(category, raw);
        if (entry) items.push(entry);
      } catch {
        // 单个坏 JSON 跳过，不阻断批次
      }
    }
  }
  return { items, filesRead };
}

function printSummary(items: Tier12ExpandedEntry[]): void {
  const byCat = new Map<string, number>();
  const brands = new Map<string, number>();
  let withColor = 0;
  for (const item of items) {
    byCat.set(item.category, (byCat.get(item.category) ?? 0) + 1);
    brands.set(item.manufacturer, (brands.get(item.manufacturer) ?? 0) + 1);
    if (item.color) withColor += 1;
  }
  console.log(`一二线现代消费级达标 SKU：${items.length} 条（含明确颜色 ${withColor} 条，覆盖 ${brands.size} 个品牌）`);
  console.log("  类别分布：", [...byCat.entries()].map(([k, v]) => `${k}=${v}`).join(" "));
  const topBrands = [...brands.entries()].sort((a, b) => b[1] - a[1]).slice(0, 15);
  console.log("  Top 品牌：", topBrands.map(([k, v]) => `${k}(${v})`).join(" · "));
}

function applyToDb(items: Tier12ExpandedEntry[], filesRead: number, commit: string): void {
  ensureDatabase();
  const globalStore = globalThis as unknown as { __rigmateSqlite?: import("better-sqlite3").Database };
  const sqlite = globalStore.__rigmateSqlite;
  if (!sqlite) throw new Error("SQLite 连接未初始化");

  const beforeActive = (
    sqlite
      .prepare(
        "SELECT count(*) AS c FROM canonical_products WHERE merged_into IS NULL AND market_status != 'archived' AND quality_status IN ('verified', 'supported')",
      )
      .get() as { c: number }
  ).c;

  const selectStmt = sqlite.prepare("SELECT spec, quality_status, aliases, color, tags, manufacturer, series, variant, mpn FROM canonical_products WHERE id = ?");
  const updateStmt = sqlite.prepare(`
    UPDATE canonical_products
    SET spec = ?, aliases = ?, manufacturer = ?, series = ?, variant = ?, mpn = ?,
        color = ?, tags = ?, market_status = 'active', quality_status = ?, source_version = ?, updated_at = ?
    WHERE id = ?
  `);
  const insertStmt = sqlite.prepare(`
    INSERT INTO canonical_products (
      id, category, name, aliases, spec, source, ref_url, manufacturer, series, model, variant, mpn,
      name_zh, color, tags, market_status, ref_price_cents, price_channel, price_updated_at,
      quality_status, source_version, merged_into, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, 'buildcores', NULL, ?, ?, NULL, ?, ?, NULL, ?, ?, 'active', NULL, NULL, NULL, 'supported', ?, NULL, ?, ?)
  `);

  const now = new Date().toISOString();
  const versionStamp = `bc-t12-${commit.slice(0, 7)}`;
  let promoted = 0;
  let inserted = 0;
  let protectedRows = 0;

  const tx = sqlite.transaction((list: Tier12ExpandedEntry[]) => {
    for (const entry of list) {
      const existing = selectStmt.get(entry.id) as
        | {
            spec: string;
            quality_status: string;
            aliases: string;
            color: string | null;
            tags: string | null;
            manufacturer: string | null;
            series: string | null;
            variant: string | null;
            mpn: string | null;
          }
        | undefined;
      if (!existing) {
        insertStmt.run(
          entry.id,
          entry.category,
          entry.name,
          JSON.stringify(entry.aliases),
          JSON.stringify(entry.spec),
          entry.manufacturer,
          entry.series,
          entry.variant,
          entry.mpn,
          entry.color,
          JSON.stringify(entry.tags),
          versionStamp,
          now,
          now,
        );
        inserted += 1;
        continue;
      }
      if (existing.quality_status === "verified" || existing.quality_status === "rejected") {
        protectedRows += 1;
        continue;
      }
      const prevSpec = JSON.parse(existing.spec) as Record<string, unknown>;
      const mergedSpec: Record<string, unknown> = { ...prevSpec };
      for (const [k, v] of Object.entries(entry.spec)) {
        if ((mergedSpec[k] === undefined || mergedSpec[k] === null) && v !== undefined) {
          mergedSpec[k] = v;
        }
      }
      // 对 BuildCores 条目直接用新提取的 aliases（仅含 MPN 型号编码，剔除裸品牌名防误召回）
      const mergedAliases = entry.aliases;
      const prevTags = existing.tags ? (JSON.parse(existing.tags) as string[]) : [];
      const mergedTags = [...new Set([...prevTags, ...entry.tags])].slice(0, 12);
      const nextQuality = existing.quality_status === "partial" ? "supported" : existing.quality_status;
      updateStmt.run(
        JSON.stringify(mergedSpec),
        JSON.stringify(mergedAliases),
        existing.manufacturer ?? entry.manufacturer,
        existing.series ?? entry.series,
        existing.variant ?? entry.variant,
        existing.mpn ?? entry.mpn,
        existing.color ?? entry.color,
        JSON.stringify(mergedTags),
        nextQuality,
        versionStamp,
        now,
        entry.id,
      );
      if (existing.quality_status === "partial") promoted += 1;
    }
  });

  tx(items);
  resetCatalogDbCacheForTests();

  const afterActive = (
    sqlite
      .prepare(
        "SELECT count(*) AS c FROM canonical_products WHERE merged_into IS NULL AND market_status != 'archived' AND quality_status IN ('verified', 'supported')",
      )
      .get() as { c: number }
  ).c;

  recordCatalogImportRun({
    upstreamCommit: commit,
    upstreamUrl: "https://github.com/buildcores/buildcores-open-db",
    license: "ODC-By 1.0",
    sourcePath: "data/buildcores-open-db (tier12 expansion)",
    filesRead,
    importedCount: inserted + promoted,
    skippedCount: filesRead - items.length,
    errorCount: 0,
    errors: [],
  });

  console.log(
    `DB 扩容完成：活跃池 ${beforeActive} → ${afterActive} 条（升格 partial→supported：${promoted}，新增：${inserted}，跳过受保护 verified/rejected：${protectedRows}）。`,
  );
}

const commit = resolveCommit();
const { items, filesRead } = scanAll();
printSummary(items);
if (writeDb) {
  applyToDb(items, filesRead, commit);
} else {
  console.log("（dry-run，未写库；加 --db 执行事务扩容）");
}
closeDatabase();
