import { z } from "zod";
import { structuredIntentSchema, type StructuredIntent } from "@/contracts/design";
import { completeJson, type LlmConfig, type LlmJsonResult } from "@/infra/llm/client";
import type { CandidateSummary } from "@/domain/catalog/ranking";
import type { BuildItemCategory } from "@/domain/build/types";
import type { ConversationContext } from "@/domain/design/conversation-context";
import { budgetTargetTiers, budgetTierCapForCategory, TIER_SLACK, TIERED_CATEGORIES } from "@/domain/design/budget-tiers";
import { allocateCategoryBudgets } from "@/domain/design/budget-allocation";
import { existingPartCategories } from "@/domain/design/revision";
import { selectPlaybookGuidance } from "@/domain/design/playbook";
import { renderGenerationSummary, sanitizeGenerationClaim } from "@/domain/catalog/generations";
import { getAgentPrompt } from "@/application/agent/prompts/registry";

/**
 * LLM 意图解析（M30）与受约束选件（M37 / 内核恢复计划 Task D）。
 *
 * 模型只负责把自然语言目标整理成结构化偏好、并在**质量门过滤后的候选摘要**里挑选；
 * 产出必须过 Zod 严格校验，候选、价格、兼容事实不经过模型。
 * 选件守卫（validateSelectionOutput）：非法 ID、类别不符、重复类别、质量不达标、
 * 越权字段（输出 schema 之外的键）一律拒绝，调用方回退规则式排序。
 */

const optionalTrimmedString = (maxLen: number) =>
  z.preprocess((value) => {
    if (value === null || value === undefined) return undefined;
    if (typeof value !== "string") return value;
    const trimmed = value.trim();
    if (!trimmed) return undefined;
    return trimmed.length > maxLen ? trimmed.slice(0, maxLen) : trimmed;
  }, z.string().min(1).max(maxLen).optional());

const nullablePositiveNumber = z.preprocess((value) => {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) return value;
    return parsed === 0 ? null : parsed;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return value;
    return value === 0 ? null : value;
  }
  return value;
}, z.number().positive().nullable());

const normalizedStringArray = (maxItems: number, maxLen: number) =>
  z.preprocess((value) => {
    if (value === null || value === undefined) return [];
    if (!Array.isArray(value)) return value;
    return value
      .filter((entry): entry is string => typeof entry === "string")
      .map((entry) => entry.trim())
      .filter(Boolean)
      .map((entry) => (entry.length > maxLen ? entry.slice(0, maxLen) : entry))
      .slice(0, maxItems);
  }, z.array(z.string().min(1).max(maxLen)).max(maxItems).default([]));

const normalizedRegion = z.preprocess((value) => {
  if (value === null || value === undefined) return "中国大陆";
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed ? trimmed.slice(0, 40) : "中国大陆";
  }
  return value;
}, z.string().min(1).max(40).default("中国大陆"));

const llmIntentOutputSchema = z.object({
  budgetYuan: nullablePositiveNumber,
  /** 按性能/场景目标反推的参考预算（仅在 budgetYuan 为 null 时使用，绝不静默伪造为用户原话预算） */
  recommendedBudgetYuan: nullablePositiveNumber.optional().default(null),
  /** 反推预算的一句话理由 */
  recommendedBudgetReason: optionalTrimmedString(240),
  /** 信息不足时给用户的一句针对性追问（一次只问一个缺口）；信息齐全则省略 */
  followupQuestion: optionalTrimmedString(200),
  useCases: normalizedStringArray(8, 40),
  appearance: normalizedStringArray(8, 40),
  existingParts: normalizedStringArray(20, 160),
  constraints: normalizedStringArray(20, 160),
  region: normalizedRegion,
});

export const INTENT_PROMPT_VERSION = getAgentPrompt("intent").version;
export const INTENT_SYSTEM_PROMPT = getAgentPrompt("intent").system;

export function renderIntentUserPrompt(input: {
  rawInput: string;
  explicitBudgetYuan: number | null;
}): string {
  const budgetNote =
    input.explicitBudgetYuan !== null
      ? `\n（用户已在表单明确预算 ${input.explicitBudgetYuan} 元，budgetYuan 以此为准。）`
      : "";
  return `用户目标：${input.rawInput}${budgetNote}`;
}

export async function parseIntentWithLlm(input: {
  rawInput: string;
  /** 表单显式输入的预算（元），优先于模型提取 */
  explicitBudgetYuan: number | null;
  config: LlmConfig;
  fetchImpl?: (input: string, init: RequestInit) => Promise<Response>;
  /** 调用级思考策略（缺省随全局配置）；选件/换件的降级阶梯会显式关思考 */
  thinking?: "enabled" | "disabled";
  /** 输出 token 硬顶（含思考）：按调用类型给足预算，封死滥用输出面 */
  maxTokens?: number;
}): Promise<
  LlmJsonResult<StructuredIntent> & {
    followupQuestion?: string;
    recommendedBudgetYuan?: number | null;
    recommendedBudgetReason?: string;
  }
> {
  const result = await completeJson({
    config: input.config,
    system: INTENT_SYSTEM_PROMPT,
    user: renderIntentUserPrompt({ rawInput: input.rawInput, explicitBudgetYuan: input.explicitBudgetYuan }),
    schema: llmIntentOutputSchema,
    ...(input.thinking ? { thinking: input.thinking } : {}),
    ...(input.maxTokens !== undefined ? { maxTokens: input.maxTokens } : {}),
    fetchImpl: input.fetchImpl,
  });
  if (!result.ok) return result;
  return {
    ok: true,
    data: mapLlmIntent(result.data, input.explicitBudgetYuan),
    followupQuestion: result.data.followupQuestion,
    recommendedBudgetYuan: result.data.recommendedBudgetYuan,
    recommendedBudgetReason: result.data.recommendedBudgetReason,
  };
}

function mapLlmIntent(data: z.infer<typeof llmIntentOutputSchema>, explicitBudgetYuan: number | null): StructuredIntent {
  const budgetCents =
    explicitBudgetYuan !== null
      ? Math.round(explicitBudgetYuan * 100)
      : data.budgetYuan !== null
        ? Math.round(data.budgetYuan * 100)
        : null;
  return structuredIntentSchema.parse({
    budgetCents,
    useCases: data.useCases,
    appearance: data.appearance,
    existingParts: data.existingParts,
    constraints: data.constraints,
    region: data.region,
  });
}

export const REVISION_PROMPT_VERSION = getAgentPrompt("revision").version;
export const REVISION_SYSTEM_PROMPT = getAgentPrompt("revision").system;

export async function reviseIntentWithLlm(input: {
  currentIntent: StructuredIntent;
  instruction: string;
  /** M1 会话上下文：结构化摘要 + 最近两轮用户语境，帮模型理解指代与未说出口的约束 */
  context?: ConversationContext;
  config: LlmConfig;
  fetchImpl?: (input: string, init: RequestInit) => Promise<Response>;
  /** 调用级思考策略（缺省随全局配置）；选件/换件的降级阶梯会显式关思考 */
  thinking?: "enabled" | "disabled";
  /** 输出 token 硬顶（含思考）：按调用类型给足预算，封死滥用输出面 */
  maxTokens?: number;
}): Promise<LlmJsonResult<StructuredIntent>> {
  const contextNote = input.context
    ? `\n最近用户消息：${JSON.stringify(input.context.recentUserMessages)}${
        input.context.latestTradeoffs.length > 0
          ? `\n当前方案取舍：${JSON.stringify(input.context.latestTradeoffs)}`
          : ""
      }`
    : "";
  const result = await completeJson({
    config: input.config,
    system: REVISION_SYSTEM_PROMPT,
    user: `当前意图：${JSON.stringify({
      budgetYuan: input.currentIntent.budgetCents === null ? null : input.currentIntent.budgetCents / 100,
      useCases: input.currentIntent.useCases,
      appearance: input.currentIntent.appearance,
      existingParts: input.currentIntent.existingParts,
      constraints: input.currentIntent.constraints,
      region: input.currentIntent.region,
    })}${contextNote}\n调整要求：${input.instruction}`,
    schema: llmIntentOutputSchema,
    ...(input.thinking ? { thinking: input.thinking } : {}),
    ...(input.maxTokens !== undefined ? { maxTokens: input.maxTokens } : {}),
    fetchImpl: input.fetchImpl,
  });
  if (!result.ok) return result;
  return { ok: true, data: mapLlmIntent(result.data, null) };
}

// ---- 受约束选件（Task D）----

/** 严格 schema：selections 之外的任何键（越权字段/编造规格）都会让校验失败 */
const llmSelectionOutputSchema = z.object({
  selections: z
    .array(
      z
        .object({
          category: z.string().trim().min(1).max(40),
          catalogId: z.string().trim().min(1).max(120),
          reason: z.string().trim().min(1).max(300),
        })
        .strict(),
    )
    .max(8)
    .default([]),
}).strict();

export type CatalogSelection = {
  selectedIds: Partial<Record<BuildItemCategory, string>>;
  rationaleByCategory: Partial<Record<BuildItemCategory, string>>;
};

const CATEGORIES: BuildItemCategory[] = ["cpu", "motherboard", "gpu", "ram", "storage", "psu", "cooler", "case"];

/** 提示词原文与版本由 prompts/registry 管理（版本随 AgentEvent 落库） */
export const CATALOG_SELECTION_PROMPT_VERSION = getAgentPrompt("catalog-selection").version;
const CATALOG_SELECTION_SYSTEM_PROMPT = getAgentPrompt("catalog-selection").system;

/**
 * 长 ID 短码双向映射：BuildCores 条目 ID 为 39 位随机 UUID（bc-<uuid>），
 * 轻量模型直出 JSON 时极易抄错一两位十六进制字符，触发严格白名单拒绝。
 * 超过 24 字符的 ID 在 Prompt 中改为短码（如 p-gpu-1），返回后再确定性还原并过严格守卫。
 */
export const COMPACT_ID_THRESHOLD = 24;

export function createCompactSelectionIds(candidates: readonly CandidateSummary[]): {
  promptIdOf: (canonicalId: string) => string;
  resolvePromptId: (returnedId: string) => string;
} {
  const toPrompt = new Map<string, string>();
  const toCanonical = new Map<string, string>();
  const categoryCount = new Map<BuildItemCategory, number>();
  for (const candidate of candidates) {
    if (candidate.canonicalId.length <= COMPACT_ID_THRESHOLD) {
      toPrompt.set(candidate.canonicalId, candidate.canonicalId);
      toCanonical.set(candidate.canonicalId, candidate.canonicalId);
      continue;
    }
    const next = (categoryCount.get(candidate.category) ?? 0) + 1;
    categoryCount.set(candidate.category, next);
    const shortId = `p-${candidate.category}-${next}`;
    toPrompt.set(candidate.canonicalId, shortId);
    toCanonical.set(shortId, candidate.canonicalId);
    // 若模型仍原样抄写了长 ID，也允许精确还原
    toCanonical.set(candidate.canonicalId, candidate.canonicalId);
  }
  return {
    promptIdOf: (canonicalId) => toPrompt.get(canonicalId) ?? canonicalId,
    resolvePromptId: (returnedId) => {
      const trimmed = returnedId.trim();
      return toCanonical.get(trimmed) ?? trimmed;
    },
  };
}

/** 候选摘要 → 模型提示词：只透出 Task B 产出的有限字段，不暴露数据库或全量目录 */
export function renderCatalogSelectionPrompt(input: {
  intent: StructuredIntent;
  candidates: readonly CandidateSummary[];
  promptIdOf?: (canonicalId: string) => string;
}): string {
  // 预算目标档位（budget-tiers）：提示词与守卫（tierCap）用同一张表——模型越线的选择会被忽略
  const targets = budgetTargetTiers(input.intent);
  const hasPriced = input.candidates.some((candidate) => candidate.priceCents !== null);
  const categoryBudgets =
    hasPriced && input.intent.budgetCents !== null
      ? allocateCategoryBudgets(input.intent, existingPartCategories(input.intent.existingParts))
      : null;
  const scenarioGuidance = selectPlaybookGuidance(input.intent);
  const generationSummary = renderGenerationSummary();
  const budgetPlan = targets
    ? `\n预算目标档位（没有已审核价格的候选不要高出 1 档以上，除非用户点名）：${JSON.stringify(targets)}`
    : "";
  const categoryBudgetNote = categoryBudgets
    ? `\n品类参考预算（categoryBudgets，单位：分，有已审核价格时参考此分配并控制整机合价）：${JSON.stringify(categoryBudgets)}`
    : "";
  const mapId = input.promptIdOf ?? ((id: string) => id);
  return (
    `用户意图：${JSON.stringify(input.intent)}` +
    `\n场景装机策略（scenarioGuidance）：${JSON.stringify(scenarioGuidance)}` +
    `\n当前主流平台摘要（generationSummary）：\n${generationSummary}` +
    budgetPlan +
    categoryBudgetNote +
    `\n可选候选（均已通过质量门）：${JSON.stringify(
      input.candidates.map((candidate) => {
        const rawSpecs = candidate.decisionSpecs ?? candidate.spec;
        const decisionSpecs =
          typeof rawSpecs["tier"] !== "number" && typeof candidate.effectiveTier === "number"
            ? { ...rawSpecs, tier: candidate.effectiveTier }
            : rawSpecs;
        return {
          catalogId: mapId(candidate.canonicalId),
          category: candidate.category,
          name: candidate.name,
          qualityStatus: candidate.qualityStatus,
          decisionSpecs,
          missingFields: candidate.missingFields,
          verifiedPriceCents: candidate.priceCents,
          ...(candidate.color ? { color: candidate.color } : {}),
          ...(candidate.tags && candidate.tags.length > 0 ? { tags: candidate.tags } : {}),
          ...(candidate.generation
            ? { generation: { label: candidate.generation.label, status: candidate.generation.status } }
            : {}),
          retrievalReasons: candidate.retrievalReasons,
        };
      }),
    )}\n请只在这些候选中选择。`
  );
}

/**
 * 预算档位上限（守卫用）：各类别目标档位 + 允许浮动；没有预算返回空表 = 不限制。
 * 只约束没有已审核价格的候选（有价格按价格算）。
 */
export function budgetTierCap(
  intent: Pick<StructuredIntent, "budgetCents" | "useCases">,
): Partial<Record<BuildItemCategory, number>> {
  const cap: Partial<Record<BuildItemCategory, number>> = {};
  for (const category of TIERED_CATEGORIES) {
    const value = budgetTierCapForCategory(category, intent);
    if (value !== null) cap[category] = value;
  }
  return cap;
}

/** 无已审核价格的候选高出档位上限即越线；有价格按价格算，用户点名的型号（exact/alias）不受限 */
function exceedsTierCap(entry: CandidateSummary, tierCap: Partial<Record<BuildItemCategory, number>>): boolean {
  if (entry.priceCents !== null) return false;
  if (entry.bucket === "exact" || entry.bucket === "alias") return false;
  const cap = tierCap[entry.category];
  const tier = entry.spec["tier"] ?? entry.effectiveTier;
  if (cap === undefined || typeof tier !== "number" || !Number.isFinite(tier)) return false;
  return tier > cap;
}

/**
 * 选件守卫（纯函数，评测与运行时共用）：
 * - 非法 ID / 类别不符 / 质量状态缺失（候选池外）→ 整体拒绝；
 * - 重复类别 → 忽略后续（保留首个）；
 * - 未知类别 → 忽略该条；
 * - 无已审核价格且高出档位上限（tierCap）→ 忽略该条，类别交给规则排序；
 * 返回 ok=false 时调用方必须回退规则式排序。
 */
export function validateSelectionOutput(
  candidates: readonly CandidateSummary[],
  selections: Array<{ category: string; catalogId: string; reason: string }>,
  tierCap: Partial<Record<BuildItemCategory, number>> = {},
): LlmJsonResult<CatalogSelection> {
  const allowed = new Map(candidates.map((candidate) => [candidate.canonicalId, candidate] as const));
  const selectedIds: Partial<Record<BuildItemCategory, string>> = {};
  const rationaleByCategory: Partial<Record<BuildItemCategory, string>> = {};
  for (const selection of selections) {
    if (!CATEGORIES.includes(selection.category as BuildItemCategory)) continue;
    const entry = allowed.get(selection.catalogId);
    if (!entry || entry.category !== selection.category) {
      return { ok: false, reason: "模型选择了候选列表之外的型号或不匹配的类别" };
    }
    if (entry.qualityStatus !== "verified" && entry.qualityStatus !== "supported") {
      return { ok: false, reason: "模型选择了未通过质量门的候选" };
    }
    const category = entry.category;
    if (exceedsTierCap(entry, tierCap)) continue;
    if (selectedIds[category]) continue;
    selectedIds[category] = entry.canonicalId;
    const guarded = sanitizeGenerationClaim({
      generation: entry.generation ?? null,
      retrievalReasons: entry.retrievalReasons,
      reason: selection.reason,
    });
    rationaleByCategory[category] = guarded.reason;
  }
  return { ok: true, data: { selectedIds, rationaleByCategory } };
}

export async function selectCatalogCandidatesWithLlm(input: {
  intent: StructuredIntent;
  candidates: readonly CandidateSummary[];
  config: LlmConfig;
  fetchImpl?: (input: string, init: RequestInit) => Promise<Response>;
  /** 调用级思考策略（缺省随全局配置）；选件/换件的降级阶梯会显式关思考 */
  thinking?: "enabled" | "disabled";
  /** 输出 token 硬顶（含思考）：按调用类型给足预算，封死滥用输出面 */
  maxTokens?: number;
}): Promise<LlmJsonResult<CatalogSelection>> {
  const idMap = createCompactSelectionIds(input.candidates);
  const result = await completeJson({
    config: input.config,
    system: CATALOG_SELECTION_SYSTEM_PROMPT,
    user: renderCatalogSelectionPrompt({ ...input, promptIdOf: idMap.promptIdOf }),
    schema: llmSelectionOutputSchema,
    ...(input.thinking ? { thinking: input.thinking } : {}),
    ...(input.maxTokens !== undefined ? { maxTokens: input.maxTokens } : {}),
    fetchImpl: input.fetchImpl,
  });
  if (!result.ok) return result;
  const resolvedSelections = result.data.selections.map((selection) => ({
    ...selection,
    catalogId: idMap.resolvePromptId(selection.catalogId),
  }));
  const validated = validateSelectionOutput(input.candidates, resolvedSelections, budgetTierCap(input.intent));
  if (!validated.ok) {
    console.warn("[design] 选件守卫拒绝模型输出：", JSON.stringify(result.data.selections));
  }
  return validated;
}

// ---- 检查结果驱动的换件（next-phase：检查 → 模型换件 → 再检查 有限迭代）----

export type SwapProposal = {
  category: BuildItemCategory;
  catalogId: string;
  reason: string;
};

export const SWAP_PROMPT_VERSION = getAgentPrompt("swap").version;
const SWAP_SYSTEM_PROMPT = getAgentPrompt("swap").system;

export function renderSwapPrompt(input: {
  findings: ReadonlyArray<{ ruleId: string; status: string; conclusion: string; suggestedAction: string }>;
  currentItem: { category: BuildItemCategory; label: string; spec: Record<string, unknown> };
  candidates: readonly CandidateSummary[];
  promptIdOf?: (canonicalId: string) => string;
}): string {
  const mapId = input.promptIdOf ?? ((id: string) => id);
  return `兼容检查发现：${JSON.stringify(input.findings)}\n被点名部件：${JSON.stringify(input.currentItem)}\n该类别可选替换（均已通过质量门）：${JSON.stringify(
    input.candidates.map((candidate) => ({
      catalogId: mapId(candidate.canonicalId),
      name: candidate.name,
      qualityStatus: candidate.qualityStatus,
      decisionSpecs: candidate.decisionSpecs ?? candidate.spec,
      missingFields: candidate.missingFields,
      verifiedPriceCents: candidate.priceCents,
    })),
  )}\n请选择一个替换件，或输出空 selections 表示池内没有更合适的候选。`;
}

const llmSwapOutputSchema = z
  .object({
    selections: z
      .array(
        z
          .object({
            category: z.string().trim().min(1).max(40),
            catalogId: z.string().trim().min(1).max(120),
            reason: z.string().trim().min(1).max(300),
          })
          .strict(),
      )
      .max(1)
      .default([]),
  })
  .strict();

/**
 * 换件提案（有限迭代的核心步骤）：从同类别候选池（不含当前件）选一个替换。
 * 空选择 = 模型诚实认为池内没有更合适的候选；池外 ID / 类别错配 / 越权字段整体拒绝。
 */
export async function proposeSwapWithLlm(input: {
  findings: ReadonlyArray<{ ruleId: string; status: string; conclusion: string; suggestedAction: string }>;
  currentItem: { category: BuildItemCategory; label: string; spec: Record<string, unknown> };
  candidates: readonly CandidateSummary[];
  config: LlmConfig;
  fetchImpl?: (input: string, init: RequestInit) => Promise<Response>;
  /** 调用级思考策略（缺省随全局配置）；选件/换件的降级阶梯会显式关思考 */
  thinking?: "enabled" | "disabled";
  /** 输出 token 硬顶（含思考）：按调用类型给足预算，封死滥用输出面 */
  maxTokens?: number;
}): Promise<LlmJsonResult<SwapProposal | null>> {
  const idMap = createCompactSelectionIds(input.candidates);
  const result = await completeJson({
    config: input.config,
    system: SWAP_SYSTEM_PROMPT,
    user: renderSwapPrompt({ ...input, promptIdOf: idMap.promptIdOf }),
    schema: llmSwapOutputSchema,
    ...(input.thinking ? { thinking: input.thinking } : {}),
    ...(input.maxTokens !== undefined ? { maxTokens: input.maxTokens } : {}),
    fetchImpl: input.fetchImpl,
  });
  if (!result.ok) return result;
  const rawSelection = result.data.selections[0];
  if (!rawSelection) return { ok: true, data: null };
  const selection = { ...rawSelection, catalogId: idMap.resolvePromptId(rawSelection.catalogId) };
  if (selection.category !== input.currentItem.category) {
    return { ok: false, reason: "换件提案的类别与被点名部件不符" };
  }
  // 换件不能借机升档花钱：没有已审核价格的替换件不得高出被换件档位 1 档以上
  // （规则兜底同口径；池内实在没有不升档的候选时由规则兜底放开）
  const currentTier = input.currentItem.spec["tier"];
  const swapCap: Partial<Record<BuildItemCategory, number>> =
    typeof currentTier === "number" && Number.isFinite(currentTier)
      ? { [input.currentItem.category]: currentTier + TIER_SLACK }
      : {};
  const guard = validateSelectionOutput(input.candidates, [selection], swapCap);
  if (!guard.ok) return guard;
  const catalogId = guard.data.selectedIds[input.currentItem.category];
  if (!catalogId) return { ok: false, reason: "换件提案的型号高出被换件的档位上限" };
  return {
    ok: true,
    data: {
      category: input.currentItem.category,
      catalogId,
      reason: selection.reason,
    },
  };
}
