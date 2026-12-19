import { randomUUID } from "node:crypto";
import type { StructuredIntent } from "@/contracts/design";
import type { DesignProposal } from "@/contracts/design";
import type { BuildItemCategory } from "@/domain/build/types";
import type { RankedCandidate, VerifiedPriceFact } from "@/domain/catalog/ranking";
import { unmatchedModelPhrases, type CandidateSummary } from "@/domain/catalog/ranking";
import { generateDesignProposal } from "@/domain/design/proposal";
import { composeCoherentPicks, namedPicksOf } from "@/domain/design/compose";
import { TIER_SLACK } from "@/domain/design/budget-tiers";
import { ANOMALY_TEXT } from "@/domain/design/narrative";
import { BUILD_CATEGORY_LABELS, buildCategoryLabels } from "@/domain/build/category-labels";
import { AgentRunState } from "./run-state";
import { withModelFallback } from "./fallback";
import { createRunCompatibilityCheckTool } from "./tools/compatibility-tools";
import { validateProposalGrounding, downgradeUnverifiedPrices, type GroundingReport } from "./validator";
import { isDeadlineExceeded, type AgentAttempt, type AgentRuntimeEvent } from "./runtime-types";
import type { AgentClaim } from "@/contracts/agent";
import type { AgentToolRegistry } from "./tool-contracts";
import { createAgentTools } from "./tools/registry";
import type { CandidateQualityContext } from "@/domain/design/proposal";

export type ModelSelection = {
  selectedIds: Partial<Record<BuildItemCategory, string>>;
  rationaleByCategory?: Partial<Record<BuildItemCategory, string>>;
};

/** 换件提案来源：模型给出，或模型不可用/未改善时由规则兜底 */
export type SwapSource = "model" | "rule";

/** 一次被采纳的换件（供助手叙述与审计使用） */
export type SwapRecord = {
  category: BuildItemCategory;
  fromLabel: string;
  toLabel: string;
  source: SwapSource;
  /** [换件前, 换件后] 的阻断数 */
  blocks: [number, number];
  /** [换件前, 换件后] 的警告数 */
  warns: [number, number];
};

const RULE_SWAP_REASON = "原型号与已选配件存在兼容冲突，按目录排序换成同类别里可用的型号。";

/** 规则兜底的替换候选：保持排名顺序（已含预算档位门），且不升档；没有不升档的候选时放开限制 */
function ruleSwapCandidates(entry: {
  currentItem: { spec: Record<string, unknown> };
  candidates: readonly CandidateSummary[];
}): CandidateSummary[] {
  const candidates = [...entry.candidates];
  const currentTier = entry.currentItem.spec["tier"];
  if (typeof currentTier !== "number") return candidates;
  const notHigher = candidates.filter((candidate) => {
    const tier = candidate.spec["tier"];
    return typeof tier !== "number" || tier <= currentTier + TIER_SLACK;
  });
  return notHigher.length > 0 ? notHigher : candidates;
}

/**
 * 方案生成编排器（v2 Phase 5 §8）。
 *
 * 把 design service 的生成过程接入可审计、可回退的 Runtime：
 * received → understanding → retrieved → composed → validated → answered，
 * 异常（池空/候选不足/回退/验证失败）以 anomaly 事件单独记录。
 * service 作为兼容 adapter 保留 DesignResult API 与 UX 文案；
 * 模型永远只能经守卫返回候选 ID，写路径只在 service 的落库函数里。
 */

export type RetrievalContext = {
  catalogSize: number;
  entries: RankedCandidate[];
  priceByCanonicalId: Map<string, VerifiedPriceFact>;
  qualityByCanonicalId?: Map<string, CandidateQualityContext>;
  pool: CandidateSummary[];
  missingCategories: BuildItemCategory[];
};

export type OrchestrationStatus = "ok" | "insufficient" | "empty_pool" | "blocked";

export type DesignGenerationOrchestration = {
  status: OrchestrationStatus;
  proposal: DesignProposal | null;
  missingCategories: BuildItemCategory[];
  runtimeEvents: readonly AgentRuntimeEvent[];
  claims: readonly AgentClaim[];
  attempts: readonly AgentAttempt[];
  /** 回退发生时的原因（模型路径失败 → 规则排序） */
  fallbackReason: string | null;
  usedModelPath: boolean;
  selectedCategoryCount: number;
  grounding: GroundingReport | null;
  catalogSize: number;
  poolSize: number;
  /** 质量门候选池（混合建议层的输入）：advice 调用按每类限量取用，正式路径不消费 */
  pool: CandidateSummary[];
  /** 本次运行中被采纳的换件（模型提案或规则兜底），按采纳顺序 */
  repairs: readonly SwapRecord[];
  /** 用户点名但目录里没有可用候选的型号短语（未收录，或资料不足过不了质量门）：
   *  助手必须如实说明，不能悄悄换成别的型号 */
  unavailableNamed: readonly string[];
};

export async function orchestrateDesignGeneration(input: {
  requestId: string;
  intent: StructuredIntent;
  attempt: AgentAttempt;
  categories: readonly BuildItemCategory[];
  /** 用户语句中的型号短语来源（原始目标/修订指令/已有部件）：激活召回的 exact/alias 桶 */
  modelQueries?: string[];
  retrieve: () => Omit<RetrievalContext, "pool" | "missingCategories"> & Partial<Pick<RetrievalContext, "pool" | "missingCategories">>;
  /** 守卫后的模型选择（返回 null/抛错 = 走规则回退） */
  tryModelSelection?: (pool: readonly CandidateSummary[]) => Promise<ModelSelection | null>;
  /** 受限只读工具；未传入时由 Runtime 根据同一检索上下文装配 */
  tools?: AgentToolRegistry;
  /** 实时事件钩子（agent-ui P1）：透传给 RunState，每步同步回调供总线广播 */
  onEvent?: (event: AgentRuntimeEvent) => void;
  /** 检查结果驱动的换件提案（有限迭代）：返回 null = 模型认为池内没有更优候选 */
  tryModelSwap?: (input: {
    findings: Array<{ ruleId: string; status: string; conclusion: string; suggestedAction: string }>;
    currentItem: { category: BuildItemCategory; label: string; spec: Record<string, unknown> };
    candidates: readonly CandidateSummary[];
  }) => Promise<{ category: BuildItemCategory; catalogId: string; reason: string } | null>;
}): Promise<DesignGenerationOrchestration> {
  const runState = new AgentRunState(input.attempt.attemptId, input.onEvent);
  const attempts = [input.attempt];
  // 过程文案会原样进时间线：只说用户听得懂的话，内部术语与原始报错不进 message
  runState.advance("目标已接收。");
  runState.advance("目标已整理成预算、用途与偏好。");
  let compatibilityToolRuleIds: string[] = [];

  try {
  const retrieved = input.retrieve();
  const priceByCanonicalId = retrieved.priceByCanonicalId;
  const tools = input.tools ?? createAgentTools({ entries: retrieved.entries, priceByCanonicalId });
  const pool: CandidateSummary[] = [];
  const missingCategories: BuildItemCategory[] = [];
  for (const category of input.categories) {
    const startedAt = new Date().toISOString();
    const categoryPool = [...tools.searchCatalog({ category, intent: input.intent, queries: input.modelQueries })];
    if (categoryPool.length === 0) missingCategories.push(category);
    pool.push(...categoryPool);
    // 逐类目实时事件（agent-ui P1）：时间线上每类一个检索块；分桶摘要说明候选构成
    const namedCount = categoryPool.filter((candidate) => candidate.bucket === "exact" || candidate.bucket === "alias").length;
    const diversityCount = categoryPool.filter((candidate) => candidate.bucket === "diversity").length;
    const bucketNote = namedCount > 0 ? `，点名型号 ${namedCount} 条` : "";
    const diversityNote = diversityCount > 0 ? `，另有 ${diversityCount} 个不同档位的候选` : "";
    runState.log(
      `${BUILD_CATEGORY_LABELS[category]}：命中 ${categoryPool.length} 个候选${bucketNote}${diversityNote}。`,
      {
        retrievalIds: categoryPool.map((candidate) => candidate.canonicalId),
        toolCalls: [
          {
            tool: "searchCatalog",
            attemptId: input.attempt.attemptId,
            startedAt,
            finishedAt: new Date().toISOString(),
            resultIds: categoryPool.map((candidate) => candidate.canonicalId),
          },
        ],
      },
    );
  }
  const qualityByCanonicalId = new Map(retrieved.qualityByCanonicalId ?? []);
  const evidenceByCanonicalId = new Map<string, ReadonlyArray<{ fieldPath: string; status: import("@/domain/catalog/quality").FieldQualityStatus; sourceIds: string[] }>>();
  for (const candidate of pool) {
    const evidence = tools.searchEvidence({ canonicalProductId: candidate.canonicalId });
    evidenceByCanonicalId.set(candidate.canonicalId, evidence);
    if (!qualityByCanonicalId.has(candidate.canonicalId) && evidence.length > 0) {
      qualityByCanonicalId.set(candidate.canonicalId, {
        fieldQuality: Object.fromEntries(evidence.map((item) => [item.fieldPath.replace(/^spec\./, ""), item.status])),
        evidenceSourceIds: [...new Set(evidence.flatMap((item) => item.sourceIds))],
      });
    }
  }
  runState.advance(
    `通过资料核验的候选 ${pool.length} 条。`,
    {
      retrievalIds: pool.map((candidate) => candidate.canonicalId),
      toolCalls: [
        {
          tool: "searchCatalog",
          attemptId: input.attempt.attemptId,
          startedAt: new Date().toISOString(),
          finishedAt: new Date().toISOString(),
          resultIds: pool.map((candidate) => candidate.canonicalId),
        },
        ...pool.map((candidate) => {
          const evidence = evidenceByCanonicalId.get(candidate.canonicalId) ?? [];
          return {
            tool: "searchEvidence",
            attemptId: input.attempt.attemptId,
            startedAt: new Date().toISOString(),
            finishedAt: new Date().toISOString(),
            resultIds: evidence.flatMap((item) => item.sourceIds),
          };
        }),
      ],
    },
  );

  const base: DesignGenerationOrchestration = {
    status: "ok",
    proposal: null,
    missingCategories,
    runtimeEvents: runState.all(),
    claims: [],
    attempts,
    fallbackReason: null,
    usedModelPath: false,
    selectedCategoryCount: 0,
    grounding: null,
    catalogSize: retrieved.catalogSize,
    poolSize: pool.length,
    pool,
    repairs: [],
    unavailableNamed: unmatchedModelPhrases({
      pool,
      entries: retrieved.entries,
      queries: input.modelQueries ?? [],
    }),
  };

  if (pool.length === 0) {
    runState.anomaly(ANOMALY_TEXT.EMPTY_CANDIDATE_POOL, { errorCode: "EMPTY_CANDIDATE_POOL" });
    return { ...base, status: "empty_pool", runtimeEvents: runState.all() };
  }

  // composed：模型优先（守卫内），失败回退同一 CandidateSet 的规则排序
  let preferredIds: Partial<Record<BuildItemCategory, string>> | undefined;
  let rationaleByCategory: Partial<Record<BuildItemCategory, string>> | undefined;
  let fallbackReason: string | null = null;
  let usedModelPath = false;
  if (input.tryModelSelection && !isDeadlineExceeded(input.attempt)) {
    const outcome = await withModelFallback({
      attempt: input.attempt,
      model: async () => {
        const selected = await input.tryModelSelection!(pool);
        return selected && Object.keys(selected).length > 0 ? selected : null;
      },
      rule: () => null,
    });
    if (outcome.path === "model") {
      preferredIds = outcome.value?.selectedIds;
      rationaleByCategory = outcome.value?.rationaleByCategory;
      usedModelPath = true;
    } else {
      fallbackReason = outcome.reason;
      // message 是用户在时间线上看到的说法；原始原因只进 fallback 审计字段
      runState.anomaly(ANOMALY_TEXT.MODEL_FALLBACK, {
        fallback: { reason: outcome.reason, from: input.attempt.model, to: "rule-engine" },
        errorCode: "MODEL_FALLBACK",
      });
    }
  } else if (input.tryModelSelection) {
    fallbackReason = "模型尝试已超过截止时间";
    runState.anomaly(ANOMALY_TEXT.MODEL_DEADLINE, {
      fallback: { reason: fallbackReason, from: input.attempt.model, to: "rule-engine" },
      errorCode: "MODEL_DEADLINE",
    });
  }

  // 落位：模型只负责它选中的类别，其余类别（或整条规则路径）由约束感知选件围绕已选件补齐；
  // 用户点名的型号先落位且优先于模型选择——不替换用户明确保留的硬件。
  // 挑选用的裁判是一个独立的领域规则实例：方案摘要与主张仍只来自下面注入的兼容检查工具。
  const byCategory = new Map<BuildItemCategory, CandidateSummary[]>();
  for (const candidate of pool) {
    const bucket = byCategory.get(candidate.category);
    if (bucket) bucket.push(candidate);
    else byCategory.set(candidate.category, [candidate]);
  }
  const userPins = namedPicksOf(pool);
  const selectionCheck = createRunCompatibilityCheckTool();
  preferredIds = composeCoherentPicks({
    byCategory,
    intent: input.intent,
    check: (items) => [...selectionCheck({ items })],
    pins: { ...preferredIds, ...userPins },
    qualityContextByCanonicalId: qualityByCanonicalId,
  });

  const generated = generateDesignProposal({
    requestId: input.requestId,
    intent: input.intent,
    candidates: pool,
    version: 1,
    preferredIds,
    rationaleByCategory,
    qualityContextByCanonicalId: qualityByCanonicalId,
    compatibilityCheck: (items) => {
      const findings = tools.runCompatibilityCheck({
        items: items.map((item) => ({
          id: item.id,
          category: item.category,
          label: item.label,
          spec: item.spec,
          fieldQuality: item.fieldQuality,
        })),
      });
      compatibilityToolRuleIds = findings.map((finding) => finding.ruleId);
      return [...findings];
    },
  });
  if (generated.status === "insufficient") {
    runState.anomaly(`候选不足：缺少${buildCategoryLabels(generated.missingCategories)}，这次没有生成方案。`, {
      errorCode: "INSUFFICIENT_CANDIDATES",
    });
    return {
      ...base,
      status: "insufficient",
      missingCategories: generated.missingCategories,
      fallbackReason,
      runtimeEvents: runState.all(),
    };
  }
  if (generated.status !== "ok") {
    runState.anomaly(ANOMALY_TEXT.GENERATION_UNKNOWN, { errorCode: "GENERATION_UNKNOWN" });
    return { ...base, status: "blocked", fallbackReason, runtimeEvents: runState.all() };
  }

  let proposal = generated.proposal;
  let findings = generated.findings;
  runState.advance(`已选出 ${proposal.items.length} 件配件。`);
  // 有限迭代：检查 → 换件 → 再检查，最多 2 轮。每个被点名的类别先问模型（可用时），
  // 模型给不出或提案未改善时，由规则按排名在同类别候选里找不升档的替换——模型不可用时
  // 冲突也能自动修复。只有当换件确实减少阻断（或阻断持平且警告减少）时才采纳，否则保留
  // 原组合——换件不能让冲突或 unknown 变成通过，迭代也不能把方案越改越差。
  // 用户点名的型号不参与替换（业务规格 §8：不自动替换用户明确保留的硬件）。
  const repairs: SwapRecord[] = [];
  const MAX_SWAP_ITERATIONS = 2;
  // 模型可用时先问模型；无论模型是否可用，只要还有阻断就走规则兜底
  const canAskModel = Boolean(input.tryModelSwap) && !isDeadlineExceeded(input.attempt);
  if (canAskModel || findings.some((finding) => finding.status === "block")) {
    for (let iteration = 1; iteration <= MAX_SWAP_ITERATIONS; iteration += 1) {
      const actionable = findings
        .filter((finding) => finding.status === "block" || finding.status === "warn")
        .sort((a, b) => (a.status === "block" ? -1 : 1) - (b.status === "block" ? -1 : 1));
      if (actionable.length === 0) break;

      // 规则可能同时点名冲突双方（如 CPU 与主板）；逐个被点名类别让模型判断，
      // 只考虑有替换候选的类别。模型对该类别认为无更优时返回 null，尝试下一个。
      const implicated: Array<{
        category: BuildItemCategory;
        currentItem: { category: BuildItemCategory; label: string; spec: Record<string, unknown> };
        candidates: CandidateSummary[];
      }> = [];
      for (const category of [
        ...new Set(
          actionable.flatMap((finding) => finding.itemIds.map((itemId) => generated.categoryByItemId[itemId])).filter(Boolean),
        ),
      ]) {
        // 用户点名的型号不参与替换
        if (userPins[category]) continue;
        const currentItem = proposal.items.find((item) => item.category === category);
        if (!currentItem) continue;
        const candidates = pool.filter(
          (candidate) => candidate.category === category && candidate.canonicalId !== currentItem.catalogId,
        );
        if (candidates.length > 0) {
          implicated.push({ category, currentItem: { category, label: currentItem.label, spec: currentItem.spec }, candidates });
        }
      }
      if (implicated.length === 0) break;

      let adopted: SwapRecord | null = null;
      for (const entry of implicated) {
        // ① 模型提案（可用时）；类别错配或池外 ID 的提案忽略
        const proposals: Array<{ catalogId: string; reason: string; source: SwapSource }> = [];
        if (canAskModel) {
          const swap = await input.tryModelSwap!({
            findings: actionable.map((finding) => ({
              ruleId: finding.ruleId,
              status: finding.status,
              conclusion: finding.conclusion,
              suggestedAction: finding.suggestedAction,
            })),
            currentItem: entry.currentItem,
            candidates: entry.candidates,
          });
          if (swap && swap.category === entry.category && entry.candidates.some((candidate) => candidate.canonicalId === swap.catalogId)) {
            proposals.push({ catalogId: swap.catalogId, reason: swap.reason, source: "model" });
          }
        }
        // ② 规则兜底：还有阻断时，按排名在同类别候选里找不升档的替换
        if (actionable.some((finding) => finding.status === "block")) {
          for (const candidate of ruleSwapCandidates(entry)) {
            if (!proposals.some((proposal) => proposal.catalogId === candidate.canonicalId)) {
              proposals.push({ catalogId: candidate.canonicalId, reason: RULE_SWAP_REASON, source: "rule" });
            }
          }
        }

        for (const swap of proposals) {
          const regenerated = generateDesignProposal({
            requestId: input.requestId,
            intent: input.intent,
            candidates: pool,
            version: 1,
            preferredIds: { ...preferredIds, [entry.category]: swap.catalogId },
            rationaleByCategory: { ...rationaleByCategory, [entry.category]: swap.reason },
            qualityContextByCanonicalId: qualityByCanonicalId,
            compatibilityCheck: (items) => {
              const checked = tools.runCompatibilityCheck({
                items: items.map((item) => ({
                  category: item.category,
                  label: item.label,
                  spec: item.spec,
                  fieldQuality: item.fieldQuality,
                })),
              });
              compatibilityToolRuleIds = checked.map((item) => item.ruleId);
              return [...checked];
            },
          });
          if (regenerated.status !== "ok") continue;
          const before = proposal.compatibility;
          const after = regenerated.proposal.compatibility;
          const improved =
            after.blockCount < before.blockCount ||
            (after.blockCount === before.blockCount && after.warnCount < before.warnCount);
          if (!improved) continue; // 未减少阻断/警告的换件不采纳
          const fromLabel = proposal.items.find((item) => item.category === entry.category)?.label ?? entry.currentItem.label;
          const toLabel = regenerated.proposal.items.find((item) => item.category === entry.category)?.label ?? swap.catalogId;
          const record: SwapRecord = {
            category: entry.category,
            fromLabel,
            toLabel,
            source: swap.source,
            blocks: [before.blockCount, after.blockCount],
            warns: [before.warnCount, after.warnCount],
          };
          proposal = regenerated.proposal;
          findings = regenerated.findings;
          repairs.push(record);
          adopted = record;
          runState.log(
            `第 ${iteration} 轮换件：${BUILD_CATEGORY_LABELS[entry.category]}「${fromLabel}」→「${toLabel}」（阻断 ${before.blockCount}→${after.blockCount}，警告 ${before.warnCount}→${after.warnCount}）。`,
            { retrievalIds: [swap.catalogId] },
          );
          break;
        }
        if (adopted) break;
      }
      if (!adopted) {
        runState.log(`第 ${iteration} 轮换件未产生可采纳的更优组合，保留原方案。`);
        break;
      }
      if (proposal.compatibility.status === "ok") break;
    }
  }

  // validated：grounding 验证 + 价格事实降级（基于迭代后的方案与发现）
  const grounding = validateProposalGrounding({
    proposal,
    priceByCanonicalId,
    findings,
    attemptId: input.attempt.attemptId,
  });
  if (grounding.downgradedCategories.length > 0) {
    proposal = downgradeUnverifiedPrices(proposal, grounding.downgradedCategories);
    runState.anomaly(ANOMALY_TEXT.PRICE_CLAIM_DOWNGRADED, {
      errorCode: "PRICE_CLAIM_DOWNGRADED",
    });
  }
  if (!grounding.ok) {
    runState.anomaly(ANOMALY_TEXT.GROUNDING_BLOCKED, { errorCode: "GROUNDING_BLOCKED" });
    return {
      ...base,
      status: "blocked",
      proposal: null,
      fallbackReason,
      usedModelPath,
      selectedCategoryCount: Object.keys(preferredIds ?? {}).length,
      grounding,
      repairs,
      runtimeEvents: runState.all(),
    };
  }
  runState.advance(`兼容性核验完成：${proposal.compatibility.message}`, {
    retrievalIds: pool.map((candidate) => candidate.canonicalId),
    toolCalls: [
      {
        tool: "runCompatibilityCheck",
        attemptId: input.attempt.attemptId,
        startedAt: new Date().toISOString(),
        finishedAt: new Date().toISOString(),
        resultIds: compatibilityToolRuleIds,
      },
    ],
  });
  runState.advance("方案已就绪。");
  return {
    ...base,
    status: "ok",
    proposal,
    claims: grounding.claims,
    fallbackReason,
    usedModelPath,
    selectedCategoryCount: Object.keys(preferredIds ?? {}).length,
    grounding,
    repairs,
    runtimeEvents: runState.all(),
  };
  } catch (error) {
    // 内部错误细节只进服务器日志：审计事件不携带可泄露内部实现的文本
    console.error("[agent-orchestrator] 只读工具不可用：", error);
    runState.anomaly(ANOMALY_TEXT.TOOL_UNAVAILABLE, {
      errorCode: "TOOL_UNAVAILABLE",
    });
    return {
      status: "blocked",
      proposal: null,
      missingCategories: [],
      runtimeEvents: runState.all(),
      claims: [],
      attempts,
      fallbackReason: null,
      usedModelPath: false,
      selectedCategoryCount: 0,
      grounding: null,
      catalogSize: 0,
      poolSize: 0,
      pool: [],
      repairs: [],
      unavailableNamed: [],
    };
  }
}

/** 尝试构造：promptVersion 来自 prompts/registry，deadline 由调用方策略决定 */
export function createAgentAttempt(input: { model: string; promptVersion: string; deadlineMs: number }): AgentAttempt {
  return {
    attemptId: `attempt-${randomUUID()}`,
    promptVersion: input.promptVersion,
    model: input.model,
    deadlineAt: new Date(Date.now() + input.deadlineMs).toISOString(),
  };
}
