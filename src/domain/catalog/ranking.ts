import type { StructuredIntent } from "@/contracts/design";
import type { BuildItemCategory } from "@/domain/build/types";
import { requiredFieldsOf } from "./quality";
import type { PublishStatus } from "./quality";
import {
  aliasMentionedIn,
  isVariantTail,
  modelPhrases,
  normalizeModelText,
  normalizeModelTextWithSeparators,
  splitPositiveAndNegatedClauses,
  type NormalizedText,
} from "./normalize";
import { decisionSpecsOf } from "./decision-specs";
import {
  budgetTargetTiers,
  budgetTierCapForCategory,
  gpuTierHardCap,
  isTieredCategory,
  TIER_SLACK,
} from "@/domain/design/budget-tiers";
import { allocateCategoryBudgets } from "@/domain/design/budget-allocation";
import { existingPartCategories } from "@/domain/design/revision";
import { isExcludedByDefault, resolveGeneration, type GenerationMatch } from "./generations";
import { cnBrandMarketScore, matchTier12Brand } from "./brands";
import { priceFreshnessOf } from "@/domain/price/cleaning";

/**
 * 目录候选检索与排序（内核恢复计划 Task B；M2 分桶召回）。
 *
 * 原则：
 * - 质量门是硬过滤：只有 verified / supported 产品能成为候选，partial/conflicting/stale/rejected/merged 一律排除；
 * - 排序是可测量的规范化线性得分：必填字段完整度 > 预算距离 > 用途/外观匹配 > 已有硬件约束 > 价格证据新鲜度 > 世代；
 * - 候选摘要带 retrievalReasons——每个候选为什么排在这里，必须可解释；
 * - 有 verified 价格时预算距离按金额计；没有价格时不猜金额，改按目录档位贴合预算（budget-tiers）；
 * - 世代来自世代表（generations.ts）：legacy / out_of_scope 不进默认候选池，用户点名（exact/alias）不受此限。
 */

/** 候选输入形态（loadSourcedCatalog 的行 + 价格上下文可选注入） */
export type RankedCandidate = {
  id: string;
  category: BuildItemCategory;
  name: string;
  aliases: string[];
  spec: Record<string, unknown>;
  qualityStatus: PublishStatus;
  /** 中文展示名（可选，展示层数据；只参与召回匹配，不参与规格） */
  nameZh?: string | null;
  /** 厂商名（可选，用于国内主流品牌排序微调） */
  manufacturer?: string | null;
  /** 电商化属性（v16，可选）：颜色与结构化卖点标签，用于精准筛选匹配 */
  color?: string | null;
  tags?: string[];
};

/** 已审核价格事实（Task C：只有 review_status=verified 的价格进入排序与方案） */
export type VerifiedPriceFact = {
  canonicalProductId: string;
  priceCents: number;
  /** 证据行 id（price_evidence.id），随候选摘要透出以便回溯 */
  evidenceIds: string[];
  capturedAt: string;
  /** 新鲜度分层（可选；缺省时由 ranking 按 capturedAt 实时计算） */
  freshness?: "fresh" | "aging";
};

/** 面向模型与日志的候选摘要（Task D：模型只允许看到这个形态） */
export type CandidateSummary = {
  canonicalId: string;
  category: BuildItemCategory;
  name: string;
  spec: Record<string, unknown>;
  qualityStatus: "verified" | "supported";
  sourceIds: string[];
  missingFields: string[];
  priceCents: number | null;
  retrievalReasons: string[];
  /** M2 分桶标注：exact/alias = 用户点名型号；ranked = 规则排序入选；diversity = 档位补召回 */
  bucket?: CandidateBucket;
  /** decisionSpecs 白名单投影（blueprint §6.2）：模型可见的决策字段子集，提示词一律用它替代裸 spec */
  decisionSpecs?: Record<string, unknown>;
  /** 世代判定（世代表）：null = 字段缺失或表里没有，排序中性 */
  generation?: GenerationMatch | null;
  /** 电商化展示/匹配元数据（可选，透传自目录条目） */
  color?: string | null;
  tags?: string[];
  /** 运行时同芯片参考档位（仅排序/预算档位守卫使用，不写入 spec 或数据库） */
  effectiveTier?: number;
  /** 已审核价格的新鲜度分层（fresh ≤7 天 / aging 8–30 天） */
  priceFreshness?: "fresh" | "aging";
};

/** 候选摘要可携带的来源等级：sourceIds 由应用层按证据链回填，领域层保持纯函数 */

/** 候选名称必须能作为方案项/配件标签（≤160，与 build_items.label 上限一致）；超长名称 = 导入脏数据，不进候选空间 */
export const MAX_CANDIDATE_NAME_LENGTH = 160;

function isCandidateNameUsable(name: unknown): boolean {
  return typeof name === "string" && name.trim().length > 0 && name.trim().length <= MAX_CANDIDATE_NAME_LENGTH;
}

/** 质量硬过滤：verified/supported 之外一律不进候选空间；超长名称条目一并排除 */
export function filterQualityCandidates<T extends { qualityStatus: PublishStatus }>(entries: T[]): T[] {
  return entries.filter(
    (entry) =>
      (entry.qualityStatus === "verified" || entry.qualityStatus === "supported") &&
      isCandidateNameUsable((entry as { name?: unknown }).name),
  );
}

function missingFieldsOf(candidate: RankedCandidate): string[] {
  const required = requiredFieldsOf(candidate.category);
  return required.filter((field) => candidate.spec[field] === undefined || candidate.spec[field] === null);
}


/** 档位项（无已审核价格时预算的落点）：贴合目标档位 +20，每偏一档 −5；高出目标 TIER_SLACK 档以上每档 −30 */
const TIER_MATCH_BONUS = 20;
const TIER_DISTANCE_COST = 5;
const TIER_OVER_PENALTY = 30;

/**
 * 单类别候选排序。得分为显式加总的线性分（便于测试与解释）：
 *   完整度（0–40）+ 预算（有价格：超支 −30 / 预算内 +20；无价格：按预算档位贴合度 ±20）
 *   + 外观（10）+ 约束（5）+ 价格新鲜度（5）+ 性能分归一化（0–10，来自数据集 perf_score 定序权威）
 *   + 世代（current +6 / prior 0 / legacy·范围外 −30；后两者还会被默认池策略剔除）
 * 同分时预算内价格更高者靠前（同等条件下选更高档），价格缺失者排在其后。
 * 排序只决定顺序；能不能进方案仍由质量门与上层选择逻辑决定。
 */
function matchStructuredPreference(
  candidate: RankedCandidate,
  term: string,
): { bonus: number; reason: string } | null {
  const normalized = term.trim().toLowerCase();
  if (!normalized) return null;
  const tags = (candidate.tags ?? []).map((tag) => tag.toLowerCase());
  const color = candidate.color?.trim().toLowerCase() ?? "";
  const spec = candidate.spec;

  if (/^白色?$|^白$|纯白|雪白/.test(normalized)) {
    if (color.includes("白") || tags.some((tag) => tag.includes("白"))) {
      return { bonus: 15, reason: "命中颜色偏好：白色" };
    }
  }
  if (/^黑色?$|^黑$|纯黑/.test(normalized)) {
    if (color.includes("黑") || tags.some((tag) => tag.includes("黑"))) {
      return { bonus: 15, reason: "命中颜色偏好：黑色" };
    }
  }
  if (/海景房|全景/.test(normalized) && candidate.category === "case") {
    const style = typeof spec.caseStyle === "string" ? spec.caseStyle : "";
    if (/海景房|全景/.test(style) || tags.some((tag) => /海景房|全景/.test(tag))) {
      return { bonus: 12, reason: "命中机箱形态：海景房" };
    }
  }
  if (/360\s*水冷|360冷排/.test(normalized) && candidate.category === "cooler") {
    if (spec.coolerType === "aio" && spec.radiatorMm === 360) {
      return { bonus: 12, reason: "命中散热规格：360 水冷" };
    }
  } else if (/240\s*水冷|240冷排/.test(normalized) && candidate.category === "cooler") {
    if (spec.coolerType === "aio" && spec.radiatorMm === 240) {
      return { bonus: 12, reason: "命中散热规格：240 水冷" };
    }
  } else if (/水冷/.test(normalized) && candidate.category === "cooler") {
    if (spec.coolerType === "aio") {
      return { bonus: 10, reason: "命中散热形态：水冷" };
    }
  } else if (/风冷/.test(normalized) && candidate.category === "cooler") {
    if (spec.coolerType === "air") {
      return { bonus: 10, reason: "命中散热形态：风冷" };
    }
  }
  if (/64\s*g(?:b)?/i.test(normalized) && candidate.category === "ram") {
    if (typeof spec.capacityGb === "number" && spec.capacityGb >= 64) {
      return { bonus: 10, reason: "命中内存容量：64GB 及以上" };
    }
  }
  if (/2\s*t(?:b)?/i.test(normalized) && candidate.category === "storage") {
    if (typeof spec.capacityGb === "number" && spec.capacityGb >= 2000) {
      return { bonus: 10, reason: "命中存储容量：2TB 及以上" };
    }
  }
  if (/全模组/.test(normalized) && candidate.category === "psu") {
    if (typeof spec.modular === "string" && spec.modular.includes("全模组")) {
      return { bonus: 8, reason: "命中电源规格：全模组" };
    }
  }
  return null;
}

const REFERENCE_GPU_NAME_PATTERN = /\bFE\b|公版|Founders\s*Edition|参考规格/i;
const CHIP_MAKER_ONLY = new Set(["NVIDIA", "AMD", "Intel"]);

/**
 * 是否为公版（FE）或无具体板卡品牌的芯片级参考卡：
 * 大陆普通消费者买的是华硕/微星/技嘉/七彩虹/蓝宝石/索泰等非公国行零售卡，
 * 默认推荐池应剔除公版与无品牌参考卡（用户主动点名仍可命中）。
 */
export function isReferenceOrFeGpu(
  candidate: Pick<RankedCandidate, "category" | "name" | "nameZh" | "manufacturer">,
): boolean {
  if (candidate.category !== "gpu") return false;
  const label = candidate.nameZh ?? candidate.name;
  if (REFERENCE_GPU_NAME_PATTERN.test(candidate.name) || REFERENCE_GPU_NAME_PATTERN.test(label)) {
    return true;
  }
  const brand = matchTier12Brand(candidate.manufacturer, label);
  return brand === null || CHIP_MAKER_ONLY.has(brand.canonical);
}

function normalizeGpuChipKey(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/(\d+)\s+gb\b/g, "$1gb");
  return cleaned.length > 0 ? cleaned : null;
}

/** 只读汇总同芯片参考档位/性能分（仅用于运行时排序，绝不回写 spec 或数据库） */
function buildGpuChipRefMap(candidates: readonly RankedCandidate[]): Map<string, { tier?: number; perfScore?: number }> {
  const map = new Map<string, { tier?: number; perfScore?: number }>();
  for (const candidate of candidates) {
    if (candidate.category !== "gpu") continue;
    const key = normalizeGpuChipKey(candidate.spec["gpuChip"]);
    if (!key) continue;
    const tier = typeof candidate.spec["tier"] === "number" && Number.isFinite(candidate.spec["tier"])
      ? candidate.spec["tier"]
      : undefined;
    const perfScore = typeof candidate.spec["perfScore"] === "number" && Number.isFinite(candidate.spec["perfScore"])
      ? candidate.spec["perfScore"]
      : undefined;
    if (tier === undefined && perfScore === undefined) continue;
    const prev = map.get(key);
    if (!prev || (prev.tier === undefined && tier !== undefined) || (prev.perfScore === undefined && perfScore !== undefined)) {
      map.set(key, {
        tier: tier ?? prev?.tier,
        perfScore: perfScore ?? prev?.perfScore,
      });
    }
  }
  return map;
}

export function rankCandidates(
  candidates: RankedCandidate[],
  intent: StructuredIntent,
  priceByCanonicalId: Map<string, VerifiedPriceFact> = new Map(),
  now: string = new Date().toISOString(),
): CandidateSummary[] {
  const appearanceTerms = intent.appearance.map((term) => term.trim().toLowerCase()).filter(Boolean);
  const constraintTerms = intent.constraints.map((term) => term.trim().toLowerCase()).filter(Boolean);
  const budgetTargets = budgetTargetTiers(intent);
  const excludedCategories = existingPartCategories(intent.existingParts);
  const categoryBudgets = allocateCategoryBudgets(intent, excludedCategories);
  const isLocalAi = intent.useCases.some((u) => /本地部署|大模型|深度学习|炼丹|ollama|comfyui|ai\s*本地/i.test(u));
  const gpuChipRefs = buildGpuChipRefMap(candidates);
  const effectiveTierOf = (candidate: RankedCandidate): number | undefined => {
    const own = candidate.spec["tier"];
    if (typeof own === "number" && Number.isFinite(own)) return own;
    if (candidate.category !== "gpu") return undefined;
    const key = normalizeGpuChipKey(candidate.spec["gpuChip"]);
    return key ? gpuChipRefs.get(key)?.tier : undefined;
  };
  const effectivePerfOf = (candidate: RankedCandidate): number => {
    const own = candidate.spec["perfScore"];
    if (typeof own === "number" && Number.isFinite(own) && own > 0) return own;
    if (candidate.category !== "gpu") return 0;
    const key = normalizeGpuChipKey(candidate.spec["gpuChip"]);
    const ref = key ? gpuChipRefs.get(key)?.perfScore : undefined;
    return typeof ref === "number" && Number.isFinite(ref) && ref > 0 ? ref : 0;
  };
  // perf_score 归一化基准：类目内最大值（数据集口径：定序用，非跑分原值）
  const maxPerf = Math.max(0, ...candidates.map(effectivePerfOf));
  const perfBonusOf = (candidate: RankedCandidate): number => {
    const value = effectivePerfOf(candidate);
    if (value <= 0 || maxPerf === 0) return 0;
    return Math.round((value / maxPerf) * 10);
  };

  return candidates
    .map((candidate) => {
      const missing = missingFieldsOf(candidate);
      const required = requiredFieldsOf(candidate.category);
      const completeness = required.length > 0 ? (required.length - missing.length) / required.length : 1;
      const price = priceByCanonicalId.get(candidate.id) ?? null;
      const reasons: string[] = [];
      let score = 0;

      score += completeness * 40;
      reasons.push(
        missing.length === 0
          ? `必填字段 ${required.length}/${required.length} 完整`
          : `必填字段缺 ${missing.join("、")}`,
      );

      if (price !== null && intent.budgetCents !== null) {
        if (price.priceCents > intent.budgetCents) {
          score -= 30;
          reasons.push(`已审核价格 ¥${(price.priceCents / 100).toLocaleString("zh-CN")} 超出整机预算`);
        } else {
          const catTarget = categoryBudgets?.[candidate.category];
          if (catTarget && catTarget > 0) {
            const softCap = catTarget * 1.15;
            if (price.priceCents <= softCap) {
              const ratio = Math.min(1, price.priceCents / catTarget);
              score += Math.round(10 + ratio * 10);
              reasons.push(
                `已审核价格 ¥${(price.priceCents / 100).toLocaleString("zh-CN")} 贴合品类目标 ¥${Math.round(catTarget / 100).toLocaleString("zh-CN")}`,
              );
            } else {
              const overRatio = (price.priceCents - softCap) / catTarget;
              score -= Math.min(15, Math.round(overRatio * 15) + 3);
              reasons.push(
                `已审核价格 ¥${(price.priceCents / 100).toLocaleString("zh-CN")} 高于品类目标 ¥${Math.round(catTarget / 100).toLocaleString("zh-CN")}`,
              );
            }
          } else {
            score += 20;
            reasons.push(`已审核价格 ¥${(price.priceCents / 100).toLocaleString("zh-CN")} 在预算内`);
          }
        }
      } else if (price !== null) {
        reasons.push(`已有已审核价格 ¥${(price.priceCents / 100).toLocaleString("zh-CN")}（未设预算，不参与预算排序）`);
      } else if (intent.budgetCents !== null) {
        // 没有已审核价格：预算改用目录档位落地（经验口径，只定档不定价；非公显卡只读参考同芯片档位）
        const tier = effectiveTierOf(candidate);
        const target = budgetTargets && isTieredCategory(candidate.category) ? budgetTargets[candidate.category] : undefined;
        if (typeof tier === "number" && Number.isFinite(tier) && target !== undefined) {
          const cap =
            (isTieredCategory(candidate.category) ? budgetTierCapForCategory(candidate.category, intent) : null) ??
            target + TIER_SLACK;
          const delta = tier - target;
          if (tier > cap) {
            score -= TIER_OVER_PENALTY * (tier - cap);
            reasons.push(`档位 ${tier} 高出预算目标档位 ${target}（上限 ${cap}，暂无已审核价格，按档位控制预算）`);
          } else {
            score += TIER_MATCH_BONUS - TIER_DISTANCE_COST * Math.abs(delta);
            reasons.push(`档位 ${tier}，预算目标档位 ${target}（暂无已审核价格，按档位匹配预算）`);
          }
        } else {
          reasons.push("暂无已审核价格，目录也没有档位，预算无法参与排序");
        }
      }

      const freshnessInfo = price ? priceFreshnessOf(price.capturedAt, now) : null;
      const priceFreshness: "fresh" | "aging" | undefined = price
        ? price.freshness ??
          (freshnessInfo?.status === "fresh"
            ? "fresh"
            : freshnessInfo?.status === "aging"
              ? "aging"
              : undefined)
        : undefined;
      if (freshnessInfo !== null && Number.isFinite(freshnessInfo.ageDays)) {
        if (freshnessInfo.status === "fresh") {
          score += 5;
          reasons.push("行情新鲜（7 天内）");
        } else if (freshnessInfo.status === "aging") {
          score += 2;
          reasons.push("行情超过 7 天（30 天内，购买前请复核）");
        } else if (freshnessInfo.ageDays <= 90) {
          score += 1;
          reasons.push("行情较旧（超过 30 天）");
        }
      }

      const haystack = [candidate.name, ...(candidate.nameZh ? [candidate.nameZh] : []), ...candidate.aliases, ...(candidate.tags ?? [])]
        .join(" ")
        .toLowerCase();
      let appearanceBonus = 0;
      let appearanceReason: string | null = null;
      for (const term of appearanceTerms) {
        const structured = matchStructuredPreference(candidate, term);
        if (structured && structured.bonus > appearanceBonus) {
          appearanceBonus = structured.bonus;
          appearanceReason = structured.reason;
        } else if (haystack.includes(term) && 10 > appearanceBonus) {
          appearanceBonus = 10;
          appearanceReason = `命中外观偏好：${term}`;
        }
      }
      if (appearanceReason) {
        score += appearanceBonus;
        reasons.push(appearanceReason);
      }
      let constraintBonus = 0;
      let constraintReason: string | null = null;
      for (const term of constraintTerms) {
        const structured = matchStructuredPreference(candidate, term);
        if (structured && structured.bonus > constraintBonus) {
          constraintBonus = structured.bonus;
          constraintReason = structured.reason;
        } else if (haystack.includes(term) && 5 > constraintBonus) {
          constraintBonus = 5;
          constraintReason = `命中约束：${term}`;
        }
      }
      if (constraintReason) {
        score += constraintBonus;
        reasons.push(constraintReason);
      }

      const perfBonus = perfBonusOf(candidate);
      const effectiveTier = effectiveTierOf(candidate);
      const effectivePerf = effectivePerfOf(candidate);
      if (perfBonus > 0) {
        reasons.push(
          `性能分 ${effectivePerf}${typeof effectiveTier === "number" ? ` · 档位 ${effectiveTier}/10` : ""}（相对定序）`,
        );
        score += perfBonus;
      }

      // 世代：只读 spec 的结构化字段（chipset / socket / gpuChip），解析不到就是中性，不猜
      const generation = resolveGeneration(candidate.category, candidate.spec);
      if (generation) {
        score += generation.score;
        reasons.push(generation.reason);
      }

      // 中国大陆零售主流度微调（御三家/国内常见牌优先，偏海外/小众默认靠后；不盖过兼容、预算和用户点名）
      const brandRank = cnBrandMarketScore(candidate.category, candidate.manufacturer, candidate.nameZh ?? candidate.name);
      if (brandRank.score !== 0) {
        score += brandRank.score;
        if (brandRank.tier === "cn_tier1") reasons.push("国内一线主流品牌");
        if (brandRank.tier === "overseas") reasons.push("海外/国内小众品牌（默认靠后）");
      }

      // 中国大陆优先推荐 5090 D / 4090 D 国行版，非国行旗舰默认轻微靠后（不拦截用户主动点名）
      if (intent.region === "中国大陆" && candidate.category === "gpu") {
        const gpuLabel = `${String(candidate.spec["gpuChip"] ?? "")} ${candidate.name} ${candidate.nameZh ?? ""}`;
        if (/\brtx\s*(5090|4090)\b/i.test(gpuLabel) && !/\b(5090|4090)\s*d\b/i.test(gpuLabel)) {
          score -= 6;
          reasons.push("非国行 D 版，中国大陆优先推荐国行版");
        }
      }

      // 本地大模型场景：显存容量 + NVIDIA CUDA + 64GB 大内存硬权重
      if (isLocalAi && candidate.category === "gpu") {
        const vramGb = typeof candidate.spec["vramGb"] === "number" && Number.isFinite(candidate.spec["vramGb"])
          ? candidate.spec["vramGb"]
          : null;
        if (vramGb !== null) {
          if (vramGb >= 24) {
            score += 18;
            reasons.push("超大显存（≥24GB），非常适合本地大模型");
          } else if (vramGb >= 16) {
            score += 14;
            reasons.push("大显存（≥16GB），适合本地大模型部署");
          } else if (vramGb <= 8) {
            score -= 18;
            reasons.push("显存偏小（≤8GB），不适合本地大模型");
          }
        }
        const chipLabel = `${String(candidate.spec["gpuChip"] ?? "")} ${candidate.name}`;
        if (/\brtx\b|\bgeforce\b/i.test(chipLabel)) {
          score += 8;
          reasons.push("NVIDIA CUDA 生态优先");
        }
      }
      if (isLocalAi && candidate.category === "ram") {
        const capGb = typeof candidate.spec["capacityGb"] === "number" && Number.isFinite(candidate.spec["capacityGb"])
          ? candidate.spec["capacityGb"]
          : null;
        if (capGb !== null) {
          if (intent.budgetCents === null || intent.budgetCents >= 800_000) {
            if (capGb >= 64) {
              score += 18;
              reasons.push("64GB+ 大内存，支撑本地大模型加载与权重卸载");
            } else if (capGb <= 16) {
              score -= 18;
              reasons.push("16GB 内存偏小，不适合本地大模型");
            }
          } else if (capGb >= 32) {
            score += 10;
            reasons.push("32GB 内存，满足入门本地模型");
          }
        }
      }

      // 无价格时按预算约束电源瓦数与认证溢价（避免 1 万预算推 1000W/1600W 钛金旗舰电源）
      if (candidate.category === "psu" && price === null && intent.budgetCents !== null) {
        const yuan = intent.budgetCents / 100;
        const watts = typeof candidate.spec["ratedWatts"] === "number" && Number.isFinite(candidate.spec["ratedWatts"])
          ? candidate.spec["ratedWatts"]
          : null;
        const ratingText = `${String(candidate.spec["rating"] ?? "")} ${candidate.name} ${candidate.nameZh ?? ""}`.toLowerCase();
        const isTitanium = /titanium|钛金/.test(ratingText);
        const isPlatinum = /platinum|白金/.test(ratingText);
        const isGold = /gold|金牌/.test(ratingText);
        if (yuan < 7000) {
          if (watts !== null && watts >= 500 && watts <= 650) {
            score += 8;
            reasons.push("电源瓦数贴合预算");
          } else if (watts !== null && watts >= 850) {
            score -= 16;
            reasons.push("高瓦电源超出当前预算定位");
          }
          if (isTitanium || isPlatinum) score -= 12;
        } else if (yuan < 12000) {
          if (watts !== null && watts >= 650 && watts <= 850) {
            score += 8;
            reasons.push("650W–850W 瓦数贴合 1 万级预算");
          } else if (watts !== null && watts >= 1000) {
            score -= 18;
            reasons.push("千瓦级电源超出 1 万级预算定位");
          }
          if (isGold && !isTitanium && !isPlatinum) score += 4;
          if (isTitanium) {
            score -= 16;
            reasons.push("钛金旗舰电源溢价高，1 万预算优先金牌");
          } else if (isPlatinum) {
            score -= 6;
          }
        } else if (yuan < 18000) {
          if (watts !== null && watts >= 750 && watts <= 1000) score += 8;
          else if (watts !== null && watts >= 1200) score -= 16;
          if (isTitanium) score -= 12;
        } else if (yuan < 28000) {
          if (watts !== null && watts >= 850 && watts <= 1000) {
            score += 8;
            reasons.push("850W–1000W 瓦数贴合 2 万级预算");
          } else if (watts !== null && watts >= 1200) {
            score -= 14;
            reasons.push("1200W+ 旗舰电源超出 2 万级预算定位");
          }
          if (isTitanium) {
            score -= 12;
            reasons.push("钛金旗舰电源溢价高，2 万预算优先金牌/白金");
          }
        } else if (watts !== null && watts >= 850 && watts <= 1300) {
          score += 6;
        }
      }

      // 无价格且预算 ≤1.2 万时优先主流芯片组主板（避免 Z890/X870 等旗舰主板挤占核心预算）
      if (candidate.category === "motherboard" && price === null && intent.budgetCents !== null && intent.budgetCents <= 1_200_000) {
        const chipset = String(candidate.spec["chipset"] ?? "").toUpperCase();
        if (/^(B850|B860|B760|B650|B550)$/.test(chipset)) {
          score += 5;
          reasons.push("主流芯片组，预算配比合理");
        } else if (/^(Z890|Z790|X870E|X870|X670E)$/.test(chipset)) {
          score -= 8;
          reasons.push("旗舰芯片组溢价高，1.2 万以内优先主流主板");
        }
      }

      const perfScore = effectivePerf > 0 ? effectivePerf : -1;

      return {
        canonicalId: candidate.id,
        category: candidate.category,
        name: candidate.name,
        spec: candidate.spec,
        decisionSpecs: decisionSpecsOf(candidate.category, candidate.spec),
        qualityStatus: candidate.qualityStatus as "verified" | "supported",
        sourceIds: [] as string[],
        missingFields: missing,
        priceCents: price?.priceCents ?? null,
        retrievalReasons: reasons,
        generation,
        ...(candidate.color !== undefined ? { color: candidate.color } : {}),
        ...(candidate.tags ? { tags: candidate.tags } : {}),
        ...(typeof effectiveTier === "number" ? { effectiveTier } : {}),
        ...(priceFreshness ? { priceFreshness } : {}),
        __score: score,
        __perf: perfScore,
      };
    })
    .sort(
      (a, b) =>
        b.__score - a.__score ||
        (b.priceCents ?? -1) - (a.priceCents ?? -1) ||
        b.__perf - a.__perf ||
        a.canonicalId.localeCompare(b.canonicalId),
    )
    .map((scored) => {
      const { __score, __perf, ...summary } = scored;
      void __score;
      void __perf;
      return summary;
    });
}

/** 每类别保留的候选数（模型动态组合的工作集；规则式只消费第一名）。
 *  提升到 12：候选池扩容后给模型更大的组合空间，96 条摘要约 8-10k tokens 可控。 */
export const CANDIDATES_PER_CATEGORY = 12;

// ---- M2 分桶召回（launch-readiness §6 / blueprint §6.1 §6.3）----

export type CandidateBucket = "exact" | "alias" | "ranked" | "diversity";

export type CategoryRecallStats = {
  category: BuildItemCategory;
  /** 质量门内条目数（含因超长名称被排除的） */
  considered: number;
  /** 最终进入候选池的数量 */
  pooled: number;
  /** 因质量门外（partial 等）被拒的数量 */
  rejectedByQuality: number;
  /** 质量门内但名称超长被拒的数量 */
  rejectedByNameLength: number;
  /** 质量门内但按世代默认剔除的数量（legacy / out_of_scope；用户点名的不计） */
  excludedByGeneration: number;
};

/** 候选的身份文本（型号名 / 中文名 / 别名，均规范化）：点名匹配只在这几段文本上进行 */
function identityPartsOf(candidate: Pick<RankedCandidate, "name" | "nameZh" | "aliases">): string[] {
  const nameZhNorm = candidate.nameZh ? normalizeModelText(candidate.nameZh) : "";
  return [
    normalizeModelText(candidate.name),
    ...(nameZhNorm ? [nameZhNorm] : []),
    ...candidate.aliases.map(normalizeModelText).filter((alias) => alias.length >= 2),
  ];
}

/**
 * 前缀命中的变体守卫（M3 型号变体消歧的另一半）：查询是候选型号的前缀、而后面紧跟变体词
 * （RTX 4060 → RTX 4060 Ti、RTX 4070 → RTX 4070 SUPER）时不算命中——用户点名的是另一个变体。
 * aliasMatchBlockedByVariantTail 守的是「别名出现在查询里」的方向，这里守「查询出现在候选名里」的方向。
 */
function prefixHitBlockedByVariantTail(partNorm: string, phraseNorm: string): boolean {
  const index = partNorm.indexOf(phraseNorm);
  if (index < 0) return false;
  return isVariantTail(partNorm.slice(index + phraseNorm.length));
}

/** 查询短语是否点名了这个身份文本：全等，或带变体守卫的前缀命中（len≥4 防短查询误触发） */
function partNamesPhrase(partNorm: string, phraseNorm: string): boolean {
  return (
    partNorm === phraseNorm ||
    (phraseNorm.length >= 4 && partNorm.includes(phraseNorm) && !prefixHitBlockedByVariantTail(partNorm, phraseNorm))
  );
}

/**
 * 命中松紧：身份文本在查询短语之后还拖了多少字符（0 = 正好停在短语上）。
 * 同是命中时贴得紧的是用户点名的那个（点名 245K：245K 排在 245KF 前）；没有命中记 +∞。
 */
function exactMatchSlack(identityParts: readonly string[], phraseNorm: string): number {
  let slack = Number.POSITIVE_INFINITY;
  for (const part of identityParts) {
    const index = part.indexOf(phraseNorm);
    if (index < 0 || !partNamesPhrase(part, phraseNorm)) continue;
    slack = Math.min(slack, part.length - index - phraseNorm.length);
  }
  return slack;
}

/** 容量 / 功率 / 频率这类规格写法（128GB、1000W、6000MHz）：像型号短语，但不是在点名某个型号 */
const SPEC_UNIT_SUFFIX = /(gb|tb|mhz|hz|w|g)$/;

/** 还原用户打的大小写（短语抽取时会转小写）：「追风者 P200A」的说明里写 P200A 而不是 p200a；找不到就用小写形式 */
function phraseAsTyped(phrase: string, queries: readonly string[]): string {
  for (const query of queries) {
    const index = query.toLowerCase().indexOf(phrase);
    if (index >= 0) return query.slice(index, index + phrase.length);
  }
  return phrase;
}

/** 用户语句里「像型号」的短语：字母 + 至少 3 位连续数字（排除「3A」「2K」「WiFi 6」这类说法与规格单位） */
export function modelLikePhrases(text: string): string[] {
  return modelPhrases(text).filter((phrase) => {
    const compact = phrase.replace(/[^a-z0-9]/g, "");
    return /\d{3}/.test(compact) && !SPEC_UNIT_SUFFIX.test(compact);
  });
}

/**
 * 点名却没有可用候选的型号短语：候选池里没有任何点名桶候选的型号名 / 中文名 / 别名与它全等、
 * 带守卫地前缀命中，或作为别名被它包含。供助手如实告诉用户「你点名的型号这次没用上」
 * （未收录，或只有资料不足的条目而过不了质量门）——不悄悄换成别的型号。
 */
export function unmatchedModelPhrases(input: {
  pool: readonly CandidateSummary[];
  entries: readonly Pick<RankedCandidate, "id" | "name" | "nameZh" | "aliases">[];
  queries: readonly string[];
}): string[] {
  const positiveQueries = (input.queries ?? []).flatMap((query) => splitPositiveAndNegatedClauses(query).positive);
  const rawPhrases = [...new Set(positiveQueries.flatMap(modelLikePhrases))];
  if (rawPhrases.length === 0) return [];
  const namedIds = new Set(
    input.pool
      .filter((candidate) => candidate.bucket === "exact" || candidate.bucket === "alias")
      .map((candidate) => candidate.canonicalId),
  );
  const parts = input.entries.filter((entry) => namedIds.has(entry.id)).flatMap(identityPartsOf);
  const isNamed = (phrase: NormalizedText): boolean =>
    parts.some(
      (part) => partNamesPhrase(part, phrase.value) || (part.length >= 2 && aliasMentionedIn(part, phrase)),
    );
  return rawPhrases
    .map(normalizeModelTextWithSeparators)
    .filter((phrase) => !isNamed(phrase))
    .map((phrase) => phraseAsTyped(phrase.value, positiveQueries));
}

/** 默认每类候选数（blueprint §5.4）；用户点名型号时扩到 RECALL_EXACT_K */
export const RECALL_DEFAULT_K = 6;
export const RECALL_EXACT_K = 20;
/** 多样性补召回上限：主池之外补不同性能档，避免候选全是同一档 */
export const RECALL_DIVERSITY_K = 2;

/**
 * 单类别分桶召回：
 * - exact：型号短语与 name/nameZh/别名规范化后**全等**（用户就打了型号本身）；
 * - alias：短语**包含**别名或中文名（"换成 4070S"、"就用小雕显卡"）；
 * - ranked：现有规则排序补满主池；用户点名型号（exact/alias 非空）时 K 扩到 20；
 * - diversity：主池之外补不同性能档 ≤2 条。
 * 硬约束不在此过滤（唯一候选不能被召回层滤掉），仍由方案层规则裁决。
 * 唯一的软策略是世代：legacy / out_of_scope 的候选不占默认池名额（新装机默认不推停产平台、
 * 服务器/专业卡），用户点名的 exact/alias 桶不受影响；全是这类候选时才放开。
 */
export function buildCategoryCandidates(input: {
  entries: RankedCandidate[];
  category: BuildItemCategory;
  intent: StructuredIntent;
  priceByCanonicalId?: Map<string, VerifiedPriceFact>;
  now?: string;
  /** 用户语句（原始目标/修订指令/已有部件）——内部抽取型号短语；空 = 不激活 exact/alias 桶 */
  queries?: string[];
}): { candidates: CandidateSummary[]; stats: CategoryRecallStats } {
  const inCategory = input.entries.filter((candidate) => candidate.category === input.category);
  const qualityPassed = inCategory.filter(
    (candidate) => candidate.qualityStatus === "verified" || candidate.qualityStatus === "supported",
  );
  const rejectedByQuality = inCategory.length - qualityPassed.length;
  const usable = qualityPassed.filter((candidate) => isCandidateNameUsable(candidate.name));
  const rejectedByNameLength = qualityPassed.length - usable.length;
  const stats: CategoryRecallStats = {
    category: input.category,
    considered: qualityPassed.length,
    pooled: 0,
    rejectedByQuality,
    rejectedByNameLength,
    excludedByGeneration: 0,
  };

  // 拆分为正向点名与否定/排除子句：防止「别用 5090 / 你疯了给我上 5090」被误判为点名锁定
  const positiveQueries: string[] = [];
  const negatedQueries: string[] = [];
  for (const query of input.queries ?? []) {
    const split = splitPositiveAndNegatedClauses(query);
    positiveQueries.push(...split.positive);
    negatedQueries.push(...split.negated);
  }

  // 规范化时保留「原文这里有没有分隔符」：纯数字别名粘在别的数字上不算点名（980 ∉ 9800X3D）
  const phraseTexts = positiveQueries.flatMap((query) => modelPhrases(query)).map(normalizeModelTextWithSeparators);
  const phraseNorms = phraseTexts.map((text) => text.value);
  // 中文俗称没有字母+数字，不形成型号短语：中文名/中文别名匹配在整句规范化文本上进行
  const queryTexts = positiveQueries.map(normalizeModelTextWithSeparators);
  const queryNorms = queryTexts.map((text) => text.value);
  const exactIds = new Set<string>();
  const namedIds = new Set<string>();
  // exact 候选的命中松紧（见 exactMatchSlack）：同是命中时贴得紧的排前面
  const exactSlack = new Map<string, number>();
  if (phraseNorms.length > 0 || queryNorms.length > 0) {
    for (const candidate of usable) {
      const identityParts = identityPartsOf(candidate);
      const nameZhNorm = candidate.nameZh ? normalizeModelText(candidate.nameZh) : "";
      // exact：全等，或查询是型号全名的子串（前缀命中，launch-readiness §6.1；len≥4 防短查询误触发）
      const exactHit =
        phraseNorms.some((phrase) => identityParts.some((part) => partNamesPhrase(part, phrase))) ||
        queryNorms.some((query) => identityParts.some((part) => part === query));
      if (exactHit) {
        exactIds.add(candidate.id);
        namedIds.add(candidate.id);
        const slacks = phraseNorms
          .map((phrase) => exactMatchSlack(identityParts, phrase))
          .filter((slack) => Number.isFinite(slack));
        exactSlack.set(candidate.id, slacks.length > 0 ? Math.min(...slacks) : 0);
        continue;
      }
      // alias：别名/中文名包含于查询（"换成 4070S""就想用七彩虹巡洋舰"）；
      // 命中点尾部是变体（5090 Ti≠5090、7800X3D≠7800X）、纯数字别名粘在别的数字上（980 ∉ 9800X3D）时拒绝
      const aliasNorms = candidate.aliases.map(normalizeModelText).filter((alias) => alias.length >= 2);
      const aliasHit =
        aliasNorms.some(
          (alias) => phraseTexts.some((text) => aliasMentionedIn(alias, text)) || queryTexts.some((text) => aliasMentionedIn(alias, text)),
        ) ||
        // 中文名被整句包含（"锐龙7 9800X" ⊂ "锐龙 7 9800X4D"？尾部是变体，同样拒绝）
        (nameZhNorm.length >= 2 && queryTexts.some((text) => aliasMentionedIn(nameZhNorm, text)));
      if (aliasHit) {
        namedIds.add(candidate.id);
      }
    }
  }

  // 计算被用户否定/排除的型号或显卡芯片（若同时在正向点名中，则以正向点名为准）
  const excludedIds = new Set<string>();
  if (negatedQueries.length > 0) {
    const negPhraseTexts = negatedQueries.flatMap((query) => modelPhrases(query)).map(normalizeModelTextWithSeparators);
    const negPhraseNorms = negPhraseTexts.map((text) => text.value);
    const negQueryTexts = negatedQueries.map(normalizeModelTextWithSeparators);
    const negQueryNorms = negQueryTexts.map((text) => text.value);
    const excludedGpuChips = new Set<string>();
    const gpuNegTokenSet = new Set<string>();
    if (input.category === "gpu") {
      for (const q of negatedQueries) {
        for (const m of q.toLowerCase().matchAll(/\b((?:rtx|rx)\s*\d{4}(?:\s*(?:ti|super|xt|xtx|gre|d))?|\d{4}(?:\s*(?:ti|super|xt|xtx|gre))?)\b/g)) {
          gpuNegTokenSet.add(m[1]!.replace(/\s+/g, ""));
        }
      }
    }
    for (const candidate of usable) {
      if (namedIds.has(candidate.id)) continue;
      const identityParts = identityPartsOf(candidate);
      const nameZhNorm = candidate.nameZh ? normalizeModelText(candidate.nameZh) : "";
      const aliasNorms = candidate.aliases.map(normalizeModelText).filter((alias) => alias.length >= 2);
      const hitByText =
        negPhraseNorms.some((phrase) => identityParts.some((part) => partNamesPhrase(part, phrase))) ||
        negQueryNorms.some((query) => identityParts.some((part) => part === query)) ||
        aliasNorms.some(
          (alias) =>
            negPhraseTexts.some((text) => aliasMentionedIn(alias, text)) ||
            negQueryTexts.some((text) => aliasMentionedIn(alias, text)),
        ) ||
        (nameZhNorm.length >= 2 && negQueryTexts.some((text) => aliasMentionedIn(nameZhNorm, text)));
      const chipKey = input.category === "gpu" ? normalizeGpuChipKey(candidate.spec["gpuChip"]) : null;
      const chipCompact = chipKey ? chipKey.replace(/\s+/g, "") : "";
      const hitByChip =
        chipCompact.length > 0 &&
        [...gpuNegTokenSet].some((tok) => {
          if (/^(rtx|rx)/.test(tok)) {
            return chipCompact.startsWith(tok) && !isVariantTail(chipCompact.slice(tok.length));
          }
          const idx = chipCompact.indexOf(tok);
          return idx >= 0 && !isVariantTail(chipCompact.slice(idx + tok.length));
        });
      if (hitByText || hitByChip) {
        excludedIds.add(candidate.id);
        if (chipKey) excludedGpuChips.add(chipKey);
      }
    }
    if (input.category === "gpu" && excludedGpuChips.size > 0) {
      for (const candidate of usable) {
        if (namedIds.has(candidate.id)) continue;
        const chipKey = normalizeGpuChipKey(candidate.spec["gpuChip"]);
        if (chipKey && excludedGpuChips.has(chipKey)) {
          excludedIds.add(candidate.id);
        }
      }
    }
  }

  const ranked: CandidateSummary[] = rankCandidates(usable, input.intent, input.priceByCanonicalId, input.now).map(
    (summary): CandidateSummary => ({
      ...summary,
      bucket: exactIds.has(summary.canonicalId)
        ? "exact"
        : namedIds.has(summary.canonicalId)
          ? "alias"
          : "ranked",
    }),
  );

  // 桶序：exact → alias → ranked；alias 桶内保持规则排序，exact 桶内按命中松紧排（贴得紧的在前：
  // 点名 245K 时 245K 排在 245KF 前，不靠排序运气）
  const namedOrder = (candidate: CandidateSummary): number =>
    candidate.bucket === "exact" ? (exactSlack.get(candidate.canonicalId) ?? 0) : Number.MAX_SAFE_INTEGER;
  const named = ranked
    .filter((candidate) => candidate.bucket !== "ranked")
    .sort((a, b) => namedOrder(a) - namedOrder(b));
  const rankedAll = ranked.filter((candidate) => candidate.bucket === "ranked");
  // 默认池策略（世代表）：已被取代的平台 / 非消费级产品不占默认池名额；用户点名的不受影响；
  // 只有该类别能选的全是这类候选时才放开（唯一候选不能被召回层滤掉）
  const rankedEligible = rankedAll.filter((candidate) => !isExcludedByDefault(candidate.generation));
  const afterGen = rankedEligible.length > 0 ? rankedEligible : rankedAll;
  // 显卡默认池策略：大陆普通用户优先推荐有具体品牌的非公零售卡，剔除 FE 公版与无品牌参考卡；
  // 同时按预算硬封顶（如 <3.5 万剔除 tier 10 的 RTX 5090 / 4090），并排除用户明确否定的型号/芯片；
  // 全池没有合规卡时自动放开，用户主动点名（exact/alias）不受限。
  let rest = afterGen;
  if (excludedIds.size > 0) {
    const afterNegation = rest.filter((candidate) => !excludedIds.has(candidate.canonicalId));
    if (afterNegation.length > 0) rest = afterNegation;
  }
  if (input.category === "gpu") {
    const usableById = new Map(usable.map((entry) => [entry.id, entry] as const));
    const brandedAib = rest.filter((candidate) => {
      const entry = usableById.get(candidate.canonicalId);
      return entry ? !isReferenceOrFeGpu(entry) : true;
    });
    if (brandedAib.length > 0) rest = brandedAib;
    const hardCap = gpuTierHardCap(input.intent.budgetCents);
    if (hardCap !== null) {
      const withinCap = rest.filter((candidate) => {
        if (candidate.priceCents !== null) return candidate.priceCents <= (input.intent.budgetCents ?? Infinity);
        const tier = candidate.spec["tier"] ?? candidate.effectiveTier;
        return typeof tier !== "number" || !Number.isFinite(tier) || tier <= hardCap;
      });
      if (withinCap.length > 0) rest = withinCap;
    }
  }
  stats.excludedByGeneration = rankedAll.length - afterGen.length;
  const k = namedIds.size > 0 ? RECALL_EXACT_K : RECALL_DEFAULT_K;

  // 默认显卡池（无用户点名时）：单芯片软上限 3 张，避免 6 席全被同一芯片占满，释放跨芯片/跨档位给模型权衡
  const GPU_PER_CHIP_CAP = 3;
  let orderedRest = rest;
  if (input.category === "gpu" && named.length === 0 && rest.length > k) {
    const chipCounts = new Map<string, number>();
    const diversified: typeof rest = [];
    const overflow: typeof rest = [];
    for (const candidate of rest) {
      const chipKey = normalizeGpuChipKey(candidate.spec["gpuChip"]);
      if (chipKey) {
        const count = chipCounts.get(chipKey) ?? 0;
        if (count >= GPU_PER_CHIP_CAP) {
          overflow.push(candidate);
          continue;
        }
        chipCounts.set(chipKey, count + 1);
      }
      diversified.push(candidate);
    }
    orderedRest = [...diversified, ...overflow];
  }
  const pooledList = [...named, ...orderedRest].slice(0, k);

  // diversity：主池之外补未出现过的性能档 ≤2（同时读取 spec.tier 与运行时继承的 effectiveTier）
  const tierOf = (candidate: CandidateSummary): number | undefined => {
    const own = candidate.spec["tier"];
    if (typeof own === "number" && Number.isFinite(own)) return own;
    return typeof candidate.effectiveTier === "number" && Number.isFinite(candidate.effectiveTier)
      ? candidate.effectiveTier
      : undefined;
  };
  const pooledIds = new Set(pooledList.map((candidate) => candidate.canonicalId));
  const seenTiers = new Set(
    pooledList.map(tierOf).filter((tier): tier is number => typeof tier === "number"),
  );
  const diversity: typeof pooledList = [];
  for (const candidate of orderedRest) {
    if (diversity.length >= RECALL_DIVERSITY_K) break;
    if (pooledIds.has(candidate.canonicalId)) continue;
    const tier = tierOf(candidate);
    if (typeof tier === "number" && !seenTiers.has(tier)) {
      seenTiers.add(tier);
      diversity.push({ ...candidate, bucket: "diversity" });
    }
  }

  const candidates = [...pooledList, ...diversity];
  stats.pooled = candidates.length;
  return { candidates, stats };
}

/** 组装候选池：质量硬过滤 → 按类别排序 → 每类取前 N；附带无候选类别的缺失清单。
 *  已有硬件的类别排除发生在方案生成层（候选池保持完整，模型可见全局）。 */
export function buildCandidatePool(
  entries: RankedCandidate[],
  intent: StructuredIntent,
  allCategories: readonly BuildItemCategory[],
  priceByCanonicalId: Map<string, VerifiedPriceFact> = new Map(),
  now: string = new Date().toISOString(),
): { pool: CandidateSummary[]; missingCategories: BuildItemCategory[] } {
  const qualityFiltered = filterQualityCandidates(entries);
  const pool: CandidateSummary[] = [];
  const missingCategories: BuildItemCategory[] = [];
  for (const category of allCategories) {
    const ranked = rankCandidates(
      qualityFiltered.filter((candidate) => candidate.category === category),
      intent,
      priceByCanonicalId,
      now,
    ).slice(0, CANDIDATES_PER_CATEGORY);
    if (ranked.length === 0) missingCategories.push(category);
    pool.push(...ranked);
  }
  return { pool, missingCategories };
}
