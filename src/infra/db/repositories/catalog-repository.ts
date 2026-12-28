import { and, asc, desc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { specSchemaByCategory } from "@/domain/build/specs";
import { buildItemCategorySchema, type BuildItemCategory } from "@/domain/build/types";
import type { CatalogEntry } from "@/domain/catalog/seed";
import type { PublishStatus } from "@/domain/catalog/quality";
import { canonicalProductRecordSchema, type CanonicalProductRecord } from "@/contracts/catalog";
import { canonicalProducts, ensureDatabase } from "../client";

/**
 * 自有规格库仓储（M29，ADR §8.1 canonical_products）。
 *
 * 纪律：
 * - 写入前逐条过类别 schema 校验（坏数据不上线，与 JSON 加载器同一道门）；
 * - 首次入库 first-wins：种子 → 人工 → BuildCores 顺序导入，同 id 先到先得（人工精选优先于批量）；
 * - 补缺更新（ZOL 等）只允许"填空"：已核字段绝不覆盖，ref_url 只在为空时写入，
 *   且目标 id 必须已存在——新品一律走人工目录确认流程，不允许数据源静默建条目。
 * - 身份五元组与质量状态（v8）：没有证据链的新条目一律 quality_status = "partial"。
 */

export type CatalogSourceTag = "curated" | "seed" | "manual" | "hwagent" | "buildcores" | "zol" | "manufacturer_cn";

export type CatalogMarketStatus = "active" | "archived" | "draft";

export type SourcedCatalogEntry = CatalogEntry & {
  source: CatalogSourceTag;
  manufacturer: string | null;
  series: string | null;
  model: string | null;
  variant: string | null;
  mpn: string | null;
  color: string | null;
  tags: string[];
  marketStatus: CatalogMarketStatus;
  refPriceCents: number | null;
  priceChannel: string | null;
  priceUpdatedAt: string | null;
  qualityStatus: PublishStatus;
  sourceVersion: string | null;
};
export type CatalogUpdateInput = {
  id: string;
  specPatch: Record<string, unknown>;
  refUrl?: string;
  aliases?: string[];
};

export type CatalogUpdateReport = {
  updated: number;
  unchanged: number;
  missingIds: string[];
};

const SOURCE_PRIORITY: Record<CatalogSourceTag, number> = {
  curated: 0,
  seed: 1,
  hwagent: 2,
  manual: 2,
  manufacturer_cn: 3,
  buildcores: 4,
  zol: 5,
};

function parseStringArray(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string" && item.trim().length > 0) : [];
  } catch {
    return [];
  }
}

function parseMarketStatus(raw: string | null | undefined): CatalogMarketStatus {
  if (raw === "archived" || raw === "draft") return raw;
  return "active";
}

function parseEntry(row: typeof canonicalProducts.$inferSelect): SourcedCatalogEntry {
  const category = buildItemCategorySchema.parse(row.category);
  return {
    id: row.id,
    category,
    name: row.name,
    aliases: JSON.parse(row.aliases) as string[],
    // 加载即校验：库里进了坏数据时在这里炸出来，而不是流向规则引擎
    spec: specSchemaByCategory[category].parse(JSON.parse(row.spec) as Record<string, unknown>),
    source: row.source as CatalogSourceTag,
    ...(row.refUrl ? { refUrl: row.refUrl } : {}),
    manufacturer: row.manufacturer ?? null,
    series: row.series ?? null,
    model: row.model ?? null,
    variant: row.variant ?? null,
    mpn: row.mpn ?? null,
    // nameZh 缺失时给 null 而不是空串：两者在 localizer 里的语义不同
    nameZh: row.nameZh ?? null,
    color: row.color ?? null,
    tags: parseStringArray(row.tags),
    marketStatus: parseMarketStatus(row.marketStatus),
    refPriceCents: row.refPriceCents ?? null,
    priceChannel: row.priceChannel ?? null,
    priceUpdatedAt: row.priceUpdatedAt ?? null,
    qualityStatus: row.qualityStatus as PublishStatus,
    sourceVersion: row.sourceVersion ?? null,
  };
}

/** 全量读取，进程内缓存（目录在进程内不可变，与 JSON 加载器同一策略） */
let cache: SourcedCatalogEntry[] | undefined;
/** 热路径缓存：仅活跃且通过质量门的条目（跳过 2.6 万条 archived/partial 冷数据） */
let activeCache: SourcedCatalogEntry[] | undefined;

function clearCatalogCaches(): void {
  cache = undefined;
  activeCache = undefined;
}

function sortEntries(entries: SourcedCatalogEntry[]): SourcedCatalogEntry[] {
  return entries.sort(
    (a, b) =>
      SOURCE_PRIORITY[a.source] - SOURCE_PRIORITY[b.source] ||
      (a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
  );
}

export function loadCatalogEntries(): SourcedCatalogEntry[] {
  if (cache) return cache;
  const rows = ensureDatabase()
    .select()
    .from(canonicalProducts)
    .where(isNull(canonicalProducts.mergedInto))
    .orderBy(asc(canonicalProducts.name))
    .all();
  const entries = sortEntries(rows.map(parseEntry));
  cache = entries;
  return entries;
}

/** 方案生成热路径专用：SQL 直接只拉取未合并、非归档、verified/supported 的活跃精选 SKU */
export function loadActiveCatalogEntries(): SourcedCatalogEntry[] {
  if (activeCache) return activeCache;
  const rows = ensureDatabase()
    .select()
    .from(canonicalProducts)
    .where(
      and(
        isNull(canonicalProducts.mergedInto),
        ne(canonicalProducts.marketStatus, "archived"),
        inArray(canonicalProducts.qualityStatus, ["verified", "supported"]),
      ),
    )
    .orderBy(asc(canonicalProducts.name))
    .all();
  const entries = sortEntries(rows.map(parseEntry));
  activeCache = entries;
  return entries;
}

export function countCatalogEntries(): number {
  const row = ensureDatabase()
    .select({ count: sql<number>`count(*)` })
    .from(canonicalProducts)
    .get();
  return row?.count ?? 0;
}

function validateEntryInput(entry: CatalogEntry): void {
  // 写入前按类别 schema 复检：缺字段允许（unknown 纪律），坏字段拒绝
  specSchemaByCategory[entry.category].parse(entry.spec);
}

export type CatalogEntryUpsertInput = CatalogEntry & {
  source: CatalogSourceTag;
} & Partial<
    Pick<
      SourcedCatalogEntry,
      | "manufacturer"
      | "series"
      | "model"
      | "variant"
      | "mpn"
      | "nameZh"
      | "color"
      | "tags"
      | "marketStatus"
      | "refPriceCents"
      | "priceChannel"
      | "priceUpdatedAt"
      | "qualityStatus"
      | "sourceVersion"
    >
  >;

/**
 * 批量入库（初始化迁移用）。同 id 已存在则跳过（first-wins），
 * 导入方按 种子 → 人工 → BuildCores 顺序调用即可保持与三层合并一致的优先级。
 * 身份/质量列可选；未提供时按"无证据链"处理：qualityStatus = "partial"。
 */
export function upsertCatalogEntries(entries: CatalogEntryUpsertInput[]): {
  inserted: number;
  skipped: number;
} {
  const db = ensureDatabase();
  let inserted = 0;
  let skipped = 0;
  const timestamp = new Date().toISOString();
  for (const entry of entries) {
    validateEntryInput(entry);
    const result = db
      .insert(canonicalProducts)
      .values({
        id: entry.id,
        category: entry.category,
        name: entry.name,
        aliases: JSON.stringify(entry.aliases),
        spec: JSON.stringify(entry.spec),
        source: entry.source,
        refUrl: entry.refUrl ?? null,
        manufacturer: entry.manufacturer ?? null,
        series: entry.series ?? null,
        model: entry.model ?? null,
        variant: entry.variant ?? null,
        mpn: entry.mpn ?? null,
        nameZh: entry.nameZh ?? null,
        color: entry.color ?? null,
        tags: JSON.stringify(entry.tags ?? []),
        marketStatus: entry.marketStatus ?? "active",
        refPriceCents: entry.refPriceCents ?? null,
        priceChannel: entry.priceChannel ?? null,
        priceUpdatedAt: entry.priceUpdatedAt ?? null,
        qualityStatus: entry.qualityStatus ?? "partial",
        sourceVersion: entry.sourceVersion ?? null,
        createdAt: timestamp,
        updatedAt: timestamp,
      })
      .onConflictDoNothing()
      .run();
    if (result.changes > 0) inserted += 1;
    else skipped += 1;
  }
  if (inserted > 0) clearCatalogCaches();
  return { inserted, skipped };
}

/** 按质量状态/类别筛选完整产品记录（质量报表与审核队列用） */
export function listCatalogRecords(
  options: { qualityStatus?: PublishStatus; category?: string; limit?: number } = {},
): CanonicalProductRecord[] {
  const rows = ensureDatabase()
    .select()
    .from(canonicalProducts)
    .where(
      and(
        isNull(canonicalProducts.mergedInto),
        options.qualityStatus ? eq(canonicalProducts.qualityStatus, options.qualityStatus) : undefined,
        options.category ? eq(canonicalProducts.category, options.category) : undefined,
      ),
    )
    .orderBy(desc(canonicalProducts.updatedAt))
    .limit(options.limit ?? 200)
    .all();
  return rows.map((row) => {
    const entry = parseEntry(row);
    return canonicalProductRecordSchema.parse({
      id: entry.id,
      category: entry.category,
      name: entry.name,
      aliases: entry.aliases,
      spec: entry.spec,
      refUrl: entry.refUrl ?? null,
      manufacturer: entry.manufacturer,
      series: entry.series,
      model: entry.model,
      variant: entry.variant,
      mpn: entry.mpn,
      nameZh: entry.nameZh,
      color: entry.color,
      tags: entry.tags,
      marketStatus: entry.marketStatus,
      refPriceCents: entry.refPriceCents,
      priceChannel: entry.priceChannel,
      priceUpdatedAt: entry.priceUpdatedAt,
      qualityStatus: entry.qualityStatus,
      sourceVersion: entry.sourceVersion,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    });
  });
}

/**
 * 补缺更新（ZOL 等外部参数源）：只填目标条目缺失的字段，绝不覆盖已核值；
 * ref_url 只在为空时写入；目标 id 不存在时计入 missingIds 交人工处理。
 * 补丁本身先整体过 schema（哪怕目标字段已有值）——坏数据在门口炸出来，而不是被静默忽略。
 */
export function mergeCatalogUpdates(updates: CatalogUpdateInput[]): CatalogUpdateReport {
  const db = ensureDatabase();
  const report: CatalogUpdateReport = { updated: 0, unchanged: 0, missingIds: [] };
  const timestamp = new Date().toISOString();
  for (const update of updates) {
    const row = db
      .select()
      .from(canonicalProducts)
      .where(eq(canonicalProducts.id, update.id))
      .get();
    if (!row) {
      report.missingIds.push(update.id);
      continue;
    }
    const category = buildItemCategorySchema.parse(row.category);
    const currentSpec = JSON.parse(row.spec) as Record<string, unknown>;
    // 门禁一：并入补丁后整体校验——补丁值非法直接拒绝
    const validatedSpec = specSchemaByCategory[category].parse({
      ...currentSpec,
      ...update.specPatch,
    });
    // 门禁二：schema 不认识的补丁键 = 疑似拼写错误，拒绝（否则会被静默剥离、字段永远填不上）
    for (const key of Object.keys(update.specPatch)) {
      if (!(key in validatedSpec) && currentSpec[key] === undefined) {
        throw new Error(`补缺更新被拒绝：字段 "${key}" 不在 ${category} 规格 schema 中。`);
      }
    }
    // 应用纪律：已核字段不动，只补空位
    const mergedSpec: Record<string, unknown> = { ...currentSpec };
    for (const [key, value] of Object.entries(validatedSpec)) {
      if ((mergedSpec[key] === undefined || mergedSpec[key] === null) && value !== undefined) {
        mergedSpec[key] = value;
      }
    }
    const currentAliases = JSON.parse(row.aliases) as string[];
    const mergedAliases = update.aliases
      ? [...new Set([...currentAliases, ...update.aliases])]
      : currentAliases;
    const nextRefUrl = row.refUrl ?? update.refUrl ?? null;
    const changed =
      JSON.stringify(mergedSpec) !== JSON.stringify(currentSpec) ||
      mergedAliases.length !== currentAliases.length ||
      (nextRefUrl !== null && nextRefUrl !== row.refUrl);
    if (!changed) {
      report.unchanged += 1;
      continue;
    }
    db.update(canonicalProducts)
      .set({
        spec: JSON.stringify(mergedSpec),
        aliases: JSON.stringify(mergedAliases),
        refUrl: nextRefUrl,
        updatedAt: timestamp,
      })
      .where(eq(canonicalProducts.id, update.id))
      .run();
    report.updated += 1;
  }
  if (report.updated > 0) clearCatalogCaches();
  return report;
}

export function resetCatalogDbCacheForTests(): void {
  clearCatalogCaches();
}

export type CatalogEcommerceMetaPatch = Partial<{
  name: string;
  nameZh: string | null;
  aliases: string[];
  manufacturer: string | null;
  refUrl: string | null;
  color: string | null;
  tags: string[];
  marketStatus: CatalogMarketStatus;
  refPriceCents: number | null;
  priceChannel: string | null;
  priceUpdatedAt: string | null;
}>;

/** 更新商品的电商展示/行情元数据（只写传入的字段；不触碰 spec 与证据链） */
export function updateCatalogEcommerceMeta(id: string, patch: CatalogEcommerceMetaPatch): void {
  const updates: Partial<typeof canonicalProducts.$inferInsert> = {
    updatedAt: new Date().toISOString(),
  };
  if (patch.name !== undefined) updates.name = patch.name;
  if (patch.nameZh !== undefined) updates.nameZh = patch.nameZh;
  if (patch.aliases !== undefined) updates.aliases = JSON.stringify(patch.aliases);
  if (patch.manufacturer !== undefined) updates.manufacturer = patch.manufacturer;
  if (patch.refUrl !== undefined) updates.refUrl = patch.refUrl;
  if (patch.color !== undefined) updates.color = patch.color;
  if (patch.tags !== undefined) updates.tags = JSON.stringify(patch.tags);
  if (patch.marketStatus !== undefined) updates.marketStatus = patch.marketStatus;
  if (patch.refPriceCents !== undefined) updates.refPriceCents = patch.refPriceCents;
  if (patch.priceChannel !== undefined) updates.priceChannel = patch.priceChannel;
  if (patch.priceUpdatedAt !== undefined) updates.priceUpdatedAt = patch.priceUpdatedAt;

  const result = ensureDatabase()
    .update(canonicalProducts)
    .set(updates)
    .where(eq(canonicalProducts.id, id))
    .run();
  if (result.changes === 0) throw new Error(`电商元数据更新目标不存在：${id}`);
  clearCatalogCaches();
}

/** 批量把指定来源且 quality_status = partial 的冷数据标记为 archived，移出热路径 */
export function archiveCatalogBySource(source: CatalogSourceTag): number {
  const result = ensureDatabase()
    .update(canonicalProducts)
    .set({ marketStatus: "archived", updatedAt: new Date().toISOString() })
    .where(
      and(
        eq(canonicalProducts.source, source),
        eq(canonicalProducts.qualityStatus, "partial"),
        ne(canonicalProducts.marketStatus, "archived"),
      ),
    )
    .run();
  if (result.changes > 0) clearCatalogCaches();
  return result.changes;
}

/**
 * 登记 / 撤销中文展示名（domain/catalog/localization.ts 的 nameZh 数据源）。
 *
 * 展示层写入，不触碰 spec / qualityStatus / 证据链——中文名写错不会让一条数据
 * 变得"更可信"，也不该影响它是否进候选。
 */
export function setCatalogNameZh(id: string, nameZh: string | null): void {
  const trimmed = nameZh?.trim() ?? "";
  const result = ensureDatabase()
    .update(canonicalProducts)
    .set({
      nameZh: trimmed === "" ? null : trimmed,
      updatedAt: new Date().toISOString(),
    })
    .where(eq(canonicalProducts.id, id))
    .run();
  if (result.changes === 0) throw new Error(`中文名登记目标不存在：${id}`);
  clearCatalogCaches();
}

/** 自动来源重同步时修正产品级质量状态；不改规格值或来源证据。 */
export function setCatalogQualityStatus(id: string, qualityStatus: PublishStatus): void {
  const result = ensureDatabase()
    .update(canonicalProducts)
    .set({ qualityStatus, updatedAt: new Date().toISOString() })
    .where(eq(canonicalProducts.id, id))
    .run();
  if (result.changes === 0) throw new Error(`质量状态写回目标不存在：${id}`);
  clearCatalogCaches();
}

/** 审计合并用的行内快照：当前 spec、质量状态与来源版本（mergedInto 非空 = 已被并入他条） */
export type CatalogRowSnapshot = {
  id: string;
  category: ReturnType<typeof buildItemCategorySchema.parse>;
  spec: Record<string, unknown>;
  qualityStatus: PublishStatus;
  sourceVersion: string | null;
  mergedInto: string | null;
};

export function getCatalogSnapshot(id: string): CatalogRowSnapshot | null {
  const row = ensureDatabase()
    .select()
    .from(canonicalProducts)
    .where(eq(canonicalProducts.id, id))
    .get();
  if (!row) return null;
  const category = buildItemCategorySchema.parse(row.category);
  return {
    id: row.id,
    category,
    spec: specSchemaByCategory[category].parse(JSON.parse(row.spec) as Record<string, unknown>),
    qualityStatus: row.qualityStatus as PublishStatus,
    sourceVersion: row.sourceVersion ?? null,
    mergedInto: row.mergedInto ?? null,
  };
}

/** 审计合并写回：spec 先整体过 schema（坏值门口拒绝），并更新质量状态与来源版本 */
export function writeCatalogMerge(
  id: string,
  nextSpec: Record<string, unknown>,
  qualityStatus: PublishStatus,
  sourceVersion: string | null,
): void {
  const row = ensureDatabase()
    .select({ category: canonicalProducts.category })
    .from(canonicalProducts)
    .where(eq(canonicalProducts.id, id))
    .get();
  if (!row) throw new Error(`写回目标不存在：${id}`);
  const category = buildItemCategorySchema.parse(row.category);
  const validated = specSchemaByCategory[category].parse(nextSpec);
  ensureDatabase()
    .update(canonicalProducts)
    .set({
      spec: JSON.stringify(validated),
      qualityStatus,
      ...(sourceVersion !== null ? { sourceVersion } : {}),
      updatedAt: new Date().toISOString(),
    })
    .where(eq(canonicalProducts.id, id))
    .run();
  clearCatalogCaches();
}

/** 合并去重：旧 id 保留（merged_into 指向保留条目），从此不进任何候选读取路径 */
export function setProductMergedInto(duplicateId: string, keepId: string): void {
  const result = ensureDatabase()
    .update(canonicalProducts)
    .set({ mergedInto: keepId, updatedAt: new Date().toISOString() })
    .where(eq(canonicalProducts.id, duplicateId))
    .run();
  if (result.changes === 0) throw new Error(`合并目标不存在：${duplicateId}`);
  clearCatalogCaches();
}

/** 质量报表用的轻量行（只取统计所需列，spec 写入时已过 schema，读侧不再重校验） */
export type CatalogQualityRow = {
  id: string;
  category: BuildItemCategory;
  spec: Record<string, unknown>;
  source: CatalogSourceTag;
  qualityStatus: PublishStatus;
  createdAt: string;
};

export function listCatalogQualityRows(): CatalogQualityRow[] {
  return ensureDatabase()
    .select({
      id: canonicalProducts.id,
      category: canonicalProducts.category,
      spec: canonicalProducts.spec,
      source: canonicalProducts.source,
      qualityStatus: canonicalProducts.qualityStatus,
      createdAt: canonicalProducts.createdAt,
    })
    .from(canonicalProducts)
    .where(isNull(canonicalProducts.mergedInto))
    .all()
    .map((row) => ({
      id: row.id,
      category: buildItemCategorySchema.parse(row.category),
      spec: JSON.parse(row.spec) as Record<string, unknown>,
      source: row.source as CatalogSourceTag,
      qualityStatus: row.qualityStatus as PublishStatus,
      createdAt: row.createdAt,
    }));
}
