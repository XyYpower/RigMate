import type { BuildItemCategory } from "@/domain/build/types";
import type { SourcedCatalogEntry } from "@/infra/db/repositories/catalog-repository";
import { resolveGeneration, type GenerationStatus } from "./generations";

/**
 * 现代主流消费级精选子集筛选（仅用于导出 mainstream-300.csv，不动全库召回基线）。
 *
 * 目标：从 1,200+ 条活跃目录中按 8 大类配额筛出 ~350 条覆盖低/中/高各档位的现代在售 SKU，
 * 剔除 legacy/out_of_scope 平台与明确 <2021 年发布的老型号，方便用户在 Excel 里快速维护价格。
 */

export const MAINSTREAM_QUOTAS: Record<BuildItemCategory, number> = {
  cpu: 40,
  motherboard: 55,
  gpu: 55,
  ram: 40,
  storage: 35,
  psu: 40,
  cooler: 40,
  case: 45,
};

export const MIN_MAINSTREAM_RELEASE_YEAR = 2021;

const GENERATION_RANK: Record<GenerationStatus | "none", number> = {
  current: 2,
  prior: 1,
  none: 1,
  legacy: 0,
  out_of_scope: 0,
};

function numericField(spec: Record<string, unknown>, key: string): number | null {
  const value = spec[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function sourceRank(entry: SourcedCatalogEntry): number {
  if (entry.qualityStatus === "verified") return 4;
  if (entry.source === "curated") return 3;
  if (entry.source === "manual") return 2;
  return 1;
}

function comparePriority(
  a: SourcedCatalogEntry,
  b: SourcedCatalogEntry,
  genStatusById: ReadonlyMap<string, GenerationStatus | "none">,
  releaseYearById: ReadonlyMap<string, number>,
): number {
  const srcDiff = sourceRank(b) - sourceRank(a);
  if (srcDiff !== 0) return srcDiff;
  const genDiff =
    GENERATION_RANK[genStatusById.get(b.id) ?? "none"] -
    GENERATION_RANK[genStatusById.get(a.id) ?? "none"];
  if (genDiff !== 0) return genDiff;
  const yearDiff = (releaseYearById.get(b.id) ?? 0) - (releaseYearById.get(a.id) ?? 0);
  if (yearDiff !== 0) return yearDiff;
  const perfDiff = (numericField(b.spec, "perfScore") ?? 0) - (numericField(a.spec, "perfScore") ?? 0);
  if (perfDiff !== 0) return perfDiff;
  return a.name.localeCompare(b.name, "zh-CN");
}

/**
 * 类别内轮询选档：先确保低/中/高不同 tier 各取代表（避免全挤在旗舰档），
 * 剩余配额按优先级补齐。
 */
function pickBalancedByTier(sorted: SourcedCatalogEntry[], quota: number): SourcedCatalogEntry[] {
  if (sorted.length <= quota) return sorted;
  const selected: SourcedCatalogEntry[] = [];
  const selectedIds = new Set<string>();
  const buckets = new Map<string, SourcedCatalogEntry[]>();
  for (const entry of sorted) {
    const tier = numericField(entry.spec, "tier");
    const key = tier === null ? "none" : String(tier);
    const list = buckets.get(key);
    if (list) list.push(entry);
    else buckets.set(key, [entry]);
  }
  const bucketKeys = [...buckets.keys()].sort((a, b) => {
    if (a === "none") return 1;
    if (b === "none") return -1;
    return Number(b) - Number(a);
  });

  // 先按档位轮询，保证每个在售档位都能被选到
  let round = 0;
  while (selected.length < quota) {
    let addedInRound = false;
    for (const key of bucketKeys) {
      if (selected.length >= quota) break;
      const list = buckets.get(key)!;
      const candidate = list[round];
      if (!candidate || selectedIds.has(candidate.id)) continue;
      selected.push(candidate);
      selectedIds.add(candidate.id);
      addedInRound = true;
    }
    if (!addedInRound) break;
    round += 1;
  }

  // 兜底补齐
  for (const entry of sorted) {
    if (selected.length >= quota) break;
    if (selectedIds.has(entry.id)) continue;
    selected.push(entry);
    selectedIds.add(entry.id);
  }
  return selected;
}

const CATEGORY_ORDER: readonly BuildItemCategory[] = [
  "cpu",
  "motherboard",
  "gpu",
  "ram",
  "storage",
  "psu",
  "cooler",
  "case",
];

export function selectMainstreamCatalog(
  entries: readonly SourcedCatalogEntry[],
  releaseYearById: ReadonlyMap<string, number> = new Map(),
): SourcedCatalogEntry[] {
  const genStatusById = new Map<string, GenerationStatus | "none">();
  const filtered: SourcedCatalogEntry[] = [];

  for (const entry of entries) {
    if (entry.marketStatus === "archived") continue;
    if (entry.qualityStatus !== "verified" && entry.qualityStatus !== "supported") continue;
    const exempt = entry.qualityStatus === "verified" || entry.source === "manual" || entry.source === "curated";
    const gen = resolveGeneration(entry.category, entry.spec);
    genStatusById.set(entry.id, gen?.status ?? "none");
    if (!exempt && (gen?.status === "legacy" || gen?.status === "out_of_scope")) continue;
    const year = releaseYearById.get(entry.id);
    if (!exempt && year !== undefined && year < MIN_MAINSTREAM_RELEASE_YEAR) continue;
    filtered.push(entry);
  }

  const out: SourcedCatalogEntry[] = [];
  for (const category of CATEGORY_ORDER) {
    const inCategory = filtered
      .filter((entry) => entry.category === category)
      .sort((a, b) => comparePriority(a, b, genStatusById, releaseYearById));
    out.push(...pickBalancedByTier(inCategory, MAINSTREAM_QUOTAS[category]));
  }
  return out;
}
