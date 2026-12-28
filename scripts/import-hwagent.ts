import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import {
  arrayKeyOf,
  HWAGENT_FILES,
  HWAGENT_SOURCE_VERSION,
  mapHwagentRecord,
  ssdArrayOf,
  type MappedEntry,
} from "../src/infra/catalog-import/hwagent/map";
import {
  applyHwagentCorrections,
  HWAGENT_REVIEW_PATH,
  loadHwagentReview,
  type QuarantineDecision,
} from "../src/infra/catalog-import/hwagent/review";
import {
  getCatalogSnapshot,
  setCatalogQualityStatus,
  updateCatalogEcommerceMeta,
  upsertCatalogEntries,
  writeCatalogMerge,
} from "../src/infra/db/repositories/catalog-repository";
import { recordCatalogImportRun } from "../src/infra/db/repositories/catalog-import-repository";
import { appendQualityEvent } from "../src/infra/db/repositories/quality-repository";
import { closeDatabase, ensureDatabase } from "../src/infra/db/client";

/**
 * hw-agent 精选规格库导入（data/catalog/hwagent/）。
 *
 * 数据集没有逐条出处，错值靠复核裁定（data/catalog/hwagent-review.json）纠正：
 * - quarantine 条目不映射、不入候选；库内已存在的行 quality_status → rejected 并留质量事件；
 * - corrections 在映射前套用；裁定与当前数据集对不上直接报错（裁定过期必须重新复核）。
 *
 * 默认 dry-run：全量映射校验 + 报告 + 写 data/catalog/hwagent.json（provenance 审计产物）。
 * --db：额外写入 canonical_products（source=hwagent，qualityStatus=supported——
 * 厂商官网来源 + 人工校验 + 十项质量校验，够候选池门槛；verified 留给证据链盖章流程）。
 *
 * 前置：catalog-repository 的 SOURCE_PRIORITY 中 hwagent 优先级高于 buildcores/zol，
 * 导入后旧来源数据需跑 `catalog:archive-legacy` 降级归档，候选池才会只剩精选库。
 */

const DATA_DIR = "data/catalog/hwagent";
const OUT_JSON = "data/catalog/hwagent.json";
const QUARANTINE_ACTOR = "hwagent-review";

type RawFile = { _meta?: { collected_at?: string; dataset?: string } };

type LoadResult = {
  entries: MappedEntry[];
  collectedAt: string | null;
  quarantined: Array<{ sourceId: string; decision: QuarantineDecision }>;
  correctionsApplied: number;
};

function loadAll(): LoadResult {
  const review = loadHwagentReview();
  let collectedAt: string | null = null;
  const entries: MappedEntry[] = [];
  const quarantined: LoadResult["quarantined"] = [];
  let correctionsApplied = 0;
  const seen = new Set<string>();
  for (const file of HWAGENT_FILES) {
    const path = join(DATA_DIR, file);
    if (!existsSync(path)) throw new Error(`缺少数据文件：${path}`);
    const data = JSON.parse(readFileSync(path, "utf8")) as RawFile & Record<string, unknown>;
    const collected = data._meta?.collected_at;
    if (typeof collected === "string" && collected > (collectedAt ?? "")) collectedAt = collected;
    const lists: Array<[string, unknown[], string]> = [];
    const { key, hwCategory } = arrayKeyOf(file);
    lists.push([key, Array.isArray(data[key]) ? (data[key] as unknown[]) : [], hwCategory]);
    if (file === "ram_ssd_full.json") lists.push(["ssd", ssdArrayOf(data), "storage"]);
    for (const [, records, category] of lists) {
      for (const record of records) {
        const raw = record as Record<string, unknown>;
        const sourceId = String(raw.id ?? "");
        if (sourceId.length === 0) throw new Error(`${file} 存在无 id 条目`);
        if (seen.has(sourceId)) throw new Error(`hw-agent 数据集内部 id 重复：${sourceId}`);
        seen.add(sourceId);
        const quarantine = review.quarantineBySourceId.get(sourceId);
        if (quarantine) {
          quarantined.push({ sourceId, decision: quarantine });
          continue;
        }
        const corrected = applyHwagentCorrections(review, raw, sourceId);
        // override 裁定在映射阶段套用（mapHwagentRecord 内部），对不上同样抛错
        const overrides = (review.correctionsBySourceId.get(sourceId) ?? []).filter(
          (correction) => correction.kind === "override",
        ).length;
        entries.push(mapHwagentRecord(corrected.record, sourceId, category as never, review));
        correctionsApplied += corrected.applied + overrides;
      }
    }
  }
  return { entries, collectedAt, quarantined, correctionsApplied };
}

function contentHashOf(entries: MappedEntry[]): string {
  const canonical = entries
    .map((entry) => JSON.stringify([entry.id, entry.category, entry.name, entry.aliases, entry.spec, entry.nameZh]))
    .sort()
    .join("\n");
  return createHash("sha256").update(canonical).digest("hex");
}

function writeArtifact(loaded: LoadResult): void {
  const artifact = {
    provenance: {
      source: "hw-agent 精选规格库（品牌官网规格页 / 官方 PDF / 京东规格实采，人工校验）",
      collectedAt: loaded.collectedAt ?? HWAGENT_SOURCE_VERSION,
      sourceVersion: HWAGENT_SOURCE_VERSION,
      license: "项目内部使用",
      importedAt: new Date().toISOString(),
      entryCount: loaded.entries.length,
      contentHash: contentHashOf(loaded.entries),
      fieldMapping: "src/infra/catalog-import/hwagent/map.ts",
      review: {
        path: HWAGENT_REVIEW_PATH,
        quarantineIds: loaded.quarantined.map((item) => item.sourceId),
        correctionsApplied: loaded.correctionsApplied,
      },
    },
    entries: loaded.entries.map(({ id, category, name, aliases, spec }) => ({ id, category, name, aliases, spec })),
  };
  writeFileSync(OUT_JSON, JSON.stringify(artifact, null, 1), "utf8");
  console.log(`审计产物已写：${OUT_JSON}（contentHash ${artifact.provenance.contentHash.slice(0, 12)}…）`);
}

/** 库内隔离：已存在的行 → rejected + 质量事件；已是 rejected 的幂等跳过 */
function applyQuarantineToDb(loaded: LoadResult): { rejected: number; already: number; absent: number } {
  let rejected = 0;
  let already = 0;
  let absent = 0;
  for (const { sourceId, decision } of loaded.quarantined) {
    const id = `hw-${sourceId}`;
    const snapshot = getCatalogSnapshot(id);
    if (!snapshot || snapshot.mergedInto !== null) {
      absent += 1;
      continue;
    }
    if (snapshot.qualityStatus === "rejected") {
      already += 1;
      continue;
    }
    setCatalogQualityStatus(id, "rejected");
    appendQualityEvent({
      canonicalProductId: id,
      eventType: "deprecated",
      beforeJson: { qualityStatus: snapshot.qualityStatus },
      afterJson: { qualityStatus: "rejected" },
      reason: `hw-agent 复核裁定隔离（${decision.method}，${decision.decidedAt}）：${decision.reason}`,
      actor: QUARANTINE_ACTOR,
    });
    rejected += 1;
  }
  return { rejected, already, absent };
}

function importToDb(loaded: LoadResult): void {
  ensureDatabase();
  const result = upsertCatalogEntries(
    loaded.entries.map((entry) => ({
      id: entry.id,
      category: entry.category,
      name: entry.name,
      aliases: entry.aliases,
      spec: entry.spec,
      source: "hwagent" as const,
      nameZh: entry.nameZh,
      manufacturer: entry.manufacturer,
      color: entry.color,
      tags: entry.tags,
      qualityStatus: "supported" as const,
      sourceVersion: HWAGENT_SOURCE_VERSION,
    })),
  );
  // 重导刷新：hw-* 行由本脚本自有（同 cn/import.ts 对自动来源的语义），spec 整体替换
  // 保证数据集更新（如补 perf_score / 电商筛选字段）能落到已存在行上
  for (const entry of loaded.entries) {
    writeCatalogMerge(entry.id, entry.spec, "supported", HWAGENT_SOURCE_VERSION);
    updateCatalogEcommerceMeta(entry.id, {
      manufacturer: entry.manufacturer,
      color: entry.color,
      tags: entry.tags,
    });
  }
  const quarantine = applyQuarantineToDb(loaded);
  recordCatalogImportRun({
    upstreamCommit: HWAGENT_SOURCE_VERSION,
    upstreamUrl: null,
    license: "项目内部使用",
    sourcePath: DATA_DIR,
    filesRead: HWAGENT_FILES.length,
    importedCount: result.inserted,
    skippedCount: result.skipped,
    errorCount: 0,
    errors: [],
  });
  console.log(
    `DB 写入：inserted=${result.inserted} skipped=${result.skipped}（first-wins，collectedAt=${loaded.collectedAt ?? HWAGENT_SOURCE_VERSION}）；` +
      `隔离 rejected=${quarantine.rejected} 已隔离=${quarantine.already} 库内不存在=${quarantine.absent}`,
  );
}

const writeDb = process.argv.includes("--db");
const loaded = loadAll();
const byCategory = new Map<string, number>();
for (const entry of loaded.entries) byCategory.set(entry.category, (byCategory.get(entry.category) ?? 0) + 1);
console.log(`映射成功 ${loaded.entries.length} 条：`, [...byCategory.entries()].map(([k, v]) => `${k}=${v}`).join(" "));
console.log(
  `复核裁定：隔离 ${loaded.quarantined.length} 条（${loaded.quarantined.map((item) => item.sourceId).join("、") || "无"}）；字段更正套用 ${loaded.correctionsApplied} 处`,
);
writeArtifact(loaded);
if (writeDb) {
  importToDb(loaded);
} else {
  console.log("（dry-run，未写库；加 --db 写入 canonical_products）");
}
closeDatabase();
