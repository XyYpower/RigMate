import { randomUUID } from "node:crypto";
import { designRequestInputSchema, designRevisionInputSchema, type AgentEvent, type AgentRun, type DesignProposal, type DesignRequest, type DesignResult, type ExperienceAdviceItem, type StructuredIntent } from "@/contracts/design";
import { loadActiveSourcedCatalog } from "@/infra/catalog-import/load";
import { resolveLlmConfigFromEnv, type LlmConfig } from "@/infra/llm/client";
import { generateExperienceAdvice } from "./advice-llm";
import { answerHardwareQuestionWithLlm, OFF_TOPIC_REDIRECT_ANSWER } from "./qa-llm";
import { generateReferencePrices } from "./reference-price-llm";
import { guardReferencePrices } from "@/domain/design/reference-price";
import { parseIntentWithLlm, proposeSwapWithLlm, reviseIntentWithLlm, selectCatalogCandidatesWithLlm } from "./intent-llm";
import { loadPriceContext } from "./price-context";
import { parseDesignIntent, intentNeedsInput, followupQuestionFor, hasExplicitNoAppearance } from "@/domain/design/intent";
import { classifyRevision, isClearlyOffTopic, isPureConsultationInput } from "@/domain/design/revision-route";
import { buildExplainAnswer, renderAnswerDraft } from "@/domain/design/explain";
import { reviseIntentWithRules } from "@/domain/design/revision";
import { buildConversationContext } from "@/domain/design/conversation-context";
import { INTENT_FIELD_LABELS, mergeRevisionIntent, type IntentField, type RevisionMergeResult } from "@/domain/design/revision-merge";
import { diffProposals } from "@/domain/design/diff";
import type { CandidateQualityContext } from "@/domain/design/proposal";
import { buildCategoryCandidates, type CandidateSummary } from "@/domain/catalog/ranking";
import { computeEvidenceBackedFieldStatuses } from "@/application/catalog-review/service";
import {
  findDesignRequest,
  findLatestProposal,
  findProposals,
  findProposal,
  findRunForRequest,
  markProposalAccepted,
  markProposalsReplaced,
  nextProposalVersion,
  appendAgentEvent,
  saveAgentRun,
  saveDesignProposal,
  saveDesignRequest,
  updateDesignRequestIntent,
  updateDesignRequestStatus,
  findPreviousProposal,
  countAgentRuns,
  updateDesignProposalAdvice,
  updateDesignProposalReferencePrices,
} from "@/infra/db/repositories/design-repository";
import { createBuild, addBuildItem, checkBuild, getBuild } from "@/application/builds/service";
import { decorateProposalItems } from "@/infra/catalog-import/display-names";
import {
  createAgentAttempt,
  orchestrateDesignGeneration,
  type DesignGenerationOrchestration,
  type ModelSelection,
} from "@/application/agent/orchestrator";
import { CATALOG_SELECTION_PROMPT_VERSION, REVISION_PROMPT_VERSION } from "./intent-llm";
import {
  narrateBudgetPlan,
  narrateComposition,
  narrateGoal,
  narrateNamedAdopted,
  narrateNamedExisting,
  narrateRevisionAccepted,
  narrateUnavailableNamed,
  narrateValidation,
  STEP_FAILURE_TEXT,
} from "@/domain/design/narrative";
import { BUILD_CATEGORY_LABELS } from "@/domain/build/category-labels";
import type { AgentPhase, AgentRuntimeEvent } from "@/application/agent/runtime-types";
import { publishRigEvent } from "@/infra/events/design-event-bus";
import { appendAgentEventLogEntry, listAgentEventLog, nextAgentEventSeq } from "@/infra/db/repositories/agent-event-log-repository";
import type { RigEnvelope, RigEvent } from "@/contracts/agent-events";
import { modelLikePhrases, type VerifiedPriceFact } from "@/domain/catalog/ranking";
import type { BuildItemCategory } from "@/domain/build/types";

function now(): string {
  return new Date().toISOString();
}

/**
 * 富事件发射器（agent-ui P1）：每条事件实时落库 + 广播，seq 在 request 内跨 run 连续。
 * P2 起前端时间线直接消费这条流；现有 AgentEvent 降维层在 P2 切换后退役。
 */
function createRigEmitter(requestId: string): (runId: string, payload: RigEvent) => void {
  let seq = nextAgentEventSeq(requestId);
  return (runId, payload) => {
    const envelope: RigEnvelope = {
      id: `evt-${randomUUID()}`,
      seq: seq++,
      requestId,
      runId,
      at: now(),
      payload,
    };
    appendAgentEventLogEntry(envelope);
    publishRigEvent(envelope);
  };
}

/**
 * LLM 调用硬看门狗（Alpha 自测反馈 2026-10-16）：fetch abort（70s）在真实环境
 * 出现过一次未生效 → 修订流程挂死 9 分钟。此看门狗不依赖 abort——到点即以
 * fallback 兜底返回（底层 promise 结果被丢弃， eventual abort 由客户端超时自然回收）。
 * deadline = 客户端超时 + 5s 缓冲。
 */
function withLlmDeadline<T>(promise: Promise<T>, fallback: T, config: LlmConfig): Promise<T> {
  const deadlineMs = (Number(process.env.RIGMATE_LLM_TIMEOUT_MS) > 0
    ? Number(process.env.RIGMATE_LLM_TIMEOUT_MS)
    : 12_000) + 5_000;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), deadlineMs);
  });
  // 看门狗已返回后，底层 promise 迟到的失败不能变成 unhandled rejection
  promise.catch(() => undefined);
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

const LLM_FAIL = (reason: string) => ({ ok: false as const, reason });

/** 压缩候选池（选件降级阶梯）：每类只保留排序前 N 条——只减量不改字段，"事实存活"纪律不变 */
function compressCandidatePoolForRetry<T extends { category: BuildItemCategory }>(
  pool: readonly T[],
  perCategory: number,
): T[] {
  const counts = new Map<BuildItemCategory, number>();
  return pool.filter((candidate) => {
    const seen = counts.get(candidate.category) ?? 0;
    if (seen >= perCategory) return false;
    counts.set(candidate.category, seen + 1);
    return true;
  });
}

/** runtime 审计事件 → 富事件（agent-ui P1）。同名工具的批量留痕合并为一条，避免刷屏。 */
export function rigPayloadsFromRuntimeEvent(
  event: AgentRuntimeEvent,
  runId: string,
  lastPhase: AgentPhase | null,
): RigEvent[] {
  if (event.phase === "anomaly") {
    return [{
      type: "anomaly",
      runId,
      message: event.message,
      ...(event.errorCode ? { errorCode: event.errorCode } : {}),
      ...(event.fallback ? { fallback: event.fallback } : {}),
    }];
  }
  const isAdvance = event.phase !== lastPhase;
  if (!isAdvance && (!event.toolCalls || event.toolCalls.length === 0)) {
    // 同相位过程注记（换件迭代等）：作为该相位下的时间线条目
    return [{ type: "phase", runId, phase: event.phase, message: event.message }];
  }
  const out: RigEvent[] = [];
  if (isAdvance) {
    out.push({ type: "phase", runId, phase: event.phase, message: event.message });
  }
  if (event.toolCalls && event.toolCalls.length > 0) {
    const resultIdsByTool = new Map<string, string[]>();
    for (const call of event.toolCalls) {
      const ids = resultIdsByTool.get(call.tool) ?? [];
      ids.push(...call.resultIds);
      resultIdsByTool.set(call.tool, ids);
    }
    const first = event.toolCalls[0]!;
    for (const [tool, resultIds] of resultIdsByTool) {
      out.push({
        type: "tool_call",
        runId,
        tool,
        state: "done",
        detail: event.message,
        resultIds,
        startedAt: first.startedAt,
        finishedAt: first.finishedAt,
      });
    }
  }
  return out;
}

function event(runId: string, type: AgentEvent["type"], status: AgentEvent["status"], message: string): AgentEvent {
  return { id: randomUUID(), runId, type, status, message, createdAt: now() };
}

function createRun(requestId: string): { run: AgentRun; events: AgentEvent[] } {
  const runId = randomUUID();
  const events: AgentEvent[] = [];
  return {
    run: {
      id: runId,
      requestId,
      proposalId: null,
      status: "running",
      createdAt: now(),
      completedAt: null,
      events,
    },
    events,
  };
}

const CANDIDATE_CATEGORIES: BuildItemCategory[] = ["cpu", "motherboard", "gpu", "ram", "storage", "psu", "cooler", "case"];

/** 内核恢复管线（Task A/B/C）+ M2 分桶召回：目录 → 质量门 + 分桶/动态 K → 价格上下文 → 候选池 + 字段质量层 */
function retrieveCandidateContext(
  intent: StructuredIntent,
  queries: string[] = [],
): {
  catalogSize: number;
  entries: ReturnType<typeof loadActiveSourcedCatalog>["entries"];
  priceByCanonicalId: Map<string, VerifiedPriceFact>;
  pool: CandidateSummary[];
  missingCategories: BuildItemCategory[];
  qualityByCanonicalId: Map<string, CandidateQualityContext>;
} {
  const { entries, dbBacked, totalCount } = loadActiveSourcedCatalog();
  const priceByCanonicalId = loadPriceContext({ region: intent.region });
  const pool: CandidateSummary[] = [];
  const missingCategories: BuildItemCategory[] = [];
  for (const category of CANDIDATE_CATEGORIES) {
    const { candidates, stats } = buildCategoryCandidates({ entries, category, intent, priceByCanonicalId, queries });
    if (stats.pooled === 0) missingCategories.push(category);
    pool.push(...candidates);
  }
  // 字段质量层只在有证据链的库目录上解析（JSON 回退/fixture 无证据 → 空映射 = 无质量层）
  const qualityByCanonicalId = new Map<string, CandidateQualityContext>();
  if (dbBacked) {
    for (const candidate of pool) {
      try {
        qualityByCanonicalId.set(candidate.canonicalId, computeEvidenceBackedFieldStatuses(candidate.canonicalId));
      } catch {
        // 单个候选证据链异常不阻断方案生成：按无质量层处理，后续规则照常运行
      }
    }
  }
  return { catalogSize: totalCount, entries, priceByCanonicalId, pool, missingCategories, qualityByCanonicalId };
}

/**
 * 生成主路径（创建与修订共用）：意图 → 编排器（预算档位门 → 约束感知选件 → 冲突修复 → 核验）。
 * 修订流程此前走一段内联的旧生成（规则回退时每类取排名第一、不修冲突），现在两条流程同一条路，
 * 「预算压到 8000」这类调整才能得到与首次生成同样连贯的方案。
 * 富事件经 rigPayloadsFromRuntimeEvent 逐条发出；原始报错只进服务器日志与审计字段。
 */
async function runAgentGeneration(input: {
  requestId: string;
  intent: StructuredIntent;
  runId: string;
  /** 用户语句里的型号短语来源（原始目标 / 修订指令 / 已有部件）：激活召回的 exact/alias 桶 */
  modelQueries: string[];
  llmConfig: LlmConfig | null;
  emit: (payload: RigEvent) => void;
}): Promise<DesignGenerationOrchestration> {
  const { requestId, intent, runId, llmConfig, emit } = input;
  // Phase 5：生成流程接入 Agent Runtime（可审计状态机 + 守卫回退 + Claim Ledger）；
  // 本 service 是兼容 adapter——UX 文案与 DesignResult 结构保持不变。
  const attempt = createAgentAttempt({
    model: llmConfig?.model ?? "rule-engine",
    promptVersion: CATALOG_SELECTION_PROMPT_VERSION,
    // 思考模型的选件调用实测可到 60s+：截止预算 env 化（默认 20s 保持无 LLM 场景不变）
    deadlineMs: Number(process.env.RIGMATE_LLM_ATTEMPT_DEADLINE_MS) > 0
      ? Number(process.env.RIGMATE_LLM_ATTEMPT_DEADLINE_MS)
      : 20_000,
  });
  // 富事件侧的相位游标：区分主链推进与同相位过程事件（见 rigPayloadsFromRuntimeEvent）
  let rigLastPhase: AgentPhase | null = null;
  return orchestrateDesignGeneration({
    requestId,
    intent,
    attempt,
    modelQueries: input.modelQueries,
    categories: CANDIDATE_CATEGORIES,
    onEvent: (runtimeEvent) => {
      for (const payload of rigPayloadsFromRuntimeEvent(runtimeEvent, runId, rigLastPhase)) {
        emit(payload);
      }
      if (runtimeEvent.phase !== "anomaly") rigLastPhase = runtimeEvent.phase;
    },
    retrieve: () => {
      const context = retrieveCandidateContext(intent, input.modelQueries);
      return {
        catalogSize: context.catalogSize,
        entries: context.entries,
        priceByCanonicalId: context.priceByCanonicalId,
        qualityByCanonicalId: context.qualityByCanonicalId,
      };
    },
    tryModelSelection: llmConfig
      ? async (pool) => {
          // 策略阶梯（对齐 ZCode"分类失败 + 预算内重试 + 结构事实保留"的成熟语义）：
          // ① 全量池 + 关思考（M6 A/B：思考在选件上无稳定增益且 33% 超时）→
          // ② 失败 → 压缩池（每类前 4，只减量不改字段，事实存活）→ ③ 仍失败 → null，
          // 由同一 CandidateSet 的规则排序兜底。
          const attemptSelection = async (candidates: readonly CandidateSummary[], stage: string): Promise<{
            ok: boolean;
            value?: ModelSelection;
          }> => {
            const selectionStartedAt = now();
            const retryNote = stage === "compressed" ? "（缩小候选范围重试）" : "";
            emit({
              type: "tool_call", runId, tool: "select_catalog_candidates", state: "running",
              detail: `正在从通过资料核验的候选里挑选配件${retryNote}。`, resultIds: [], startedAt: selectionStartedAt, finishedAt: null,
            });
            const selection = await withLlmDeadline(
              selectCatalogCandidatesWithLlm({
                intent,
                candidates,
                config: llmConfig,
                // M6 A/B 评测（evals:live 开关对照）：关思考 6/6 过守卫（开思考 4/6、两例 70s 超时）、
                // 延迟约一半、组合质量反而更优（模型更优 2 vs 0）——选件通道思考无稳定增益，全阶梯关闭
                thinking: "disabled",
                maxTokens: 3000,
              }),
              LLM_FAIL("选件看门狗超时，已回退本地规则排序。"),
              llmConfig,
            );
            if (!selection.ok) {
              // 原始原因只进服务器日志：时间线上是统一说法（STEP_FAILURE_TEXT）
              console.warn("[design] AI 选件未成功：", selection.reason);
              emit({
                type: "tool_call", runId, tool: "select_catalog_candidates", state: "error",
                detail: STEP_FAILURE_TEXT.selection, resultIds: [], startedAt: selectionStartedAt, finishedAt: now(),
              });
              return { ok: false };
            }
            const selectedCount = Object.keys(selection.data.selectedIds).length;
            emit({
              type: "tool_call", runId, tool: "select_catalog_candidates", state: "done",
              detail: `AI 在 ${selectedCount} 类配件里提出了选择${retryNote}，兼容性仍由规则核验。`,
              resultIds: Object.values(selection.data.selectedIds),
              startedAt: selectionStartedAt, finishedAt: now(),
            });
            return {
              ok: true,
              value: {
                selectedIds: selection.data.selectedIds,
                rationaleByCategory: selection.data.rationaleByCategory,
              },
            };
          };
          const full = await attemptSelection(pool, "full");
          if (full.ok && full.value) return full.value;
          const compressedPool = compressCandidatePoolForRetry(pool, 4);
          if (compressedPool.length === pool.length) return null;
          const compressed = await attemptSelection(compressedPool, "compressed");
          return compressed.ok && compressed.value ? compressed.value : null;
        }
      : undefined,
    tryModelSwap: llmConfig
      ? async (swapInput) => {
          const swapStartedAt = now();
          // 换件是小型决策：M6 A/B 评测（evals:swap）——思考开 96s 超时失败、关思考 4.2s
          // 给出正确提案（冲突 1→0 消除），全阶关思考；失败或模型诚实认为无更优（ok+null）
          // → 该类别保留原件，规则安全网不受影响
          const proposal = await withLlmDeadline(
            proposeSwapWithLlm({ ...swapInput, config: llmConfig, thinking: "disabled", maxTokens: 1200 }),
            LLM_FAIL("换件看门狗超时，保留原组合。"),
            llmConfig,
          );
          // data = null 是模型的诚实结论（池内没有更优候选），不是错误
          if (!proposal.ok || !proposal.data) {
            if (!proposal.ok) console.warn("[design] AI 换件未成功：", proposal.reason);
            emit({
              type: "tool_call", runId, tool: "propose_swap",
              state: proposal.ok ? "done" : "error",
              detail: proposal.ok ? "AI 认为没有更合适的替换。" : STEP_FAILURE_TEXT.swap,
              resultIds: [], startedAt: swapStartedAt, finishedAt: now(),
            });
            return null;
          }
          const swap = proposal.data;
          const replacementName =
            swapInput.candidates.find((candidate) => candidate.canonicalId === swap.catalogId)?.name ?? swap.catalogId;
          emit({
            type: "tool_call", runId, tool: "propose_swap", state: "done",
            detail: `建议把${BUILD_CATEGORY_LABELS[swap.category]}换成「${replacementName}」：${swap.reason}`,
            resultIds: [swap.catalogId], startedAt: swapStartedAt, finishedAt: now(),
          });
          return swap;
        }
      : undefined,
  });
}

/**
 * 旧 AgentEvent（工作台活动流）在编排结束后的收口记录：创建与修订共用。
 * 文案保留工作台既有口径（「质量门」是工作台核验台的既有用词）。
 */
function recordGenerationOutcome(
  events: AgentEvent[],
  runId: string,
  outcome: DesignGenerationOrchestration,
  modelConfigured: boolean,
): void {
  events.push(
    event(
      runId,
      "retrieving",
      "completed",
      `本地目录就绪（${outcome.catalogSize.toLocaleString("zh-CN")} 条）；质量门（verified/supported）后有效候选 ${outcome.poolSize} 条${
        outcome.missingCategories.length > 0 ? `，缺类别：${outcome.missingCategories.join("、")}` : ""
      }。`,
    ),
  );
  if (outcome.usedModelPath) {
    events.push(event(runId, "composing", "completed", "AI 在通过质量门的候选里提出了选择，其余类别与兼容性由规则补齐和核验。"));
  } else if (modelConfigured) {
    events.push(event(runId, "composing", "waiting", "AI 选件不可用，已回退到本地规则式候选。"));
  }
}

/** 候选池里被用户点名（exact / alias 桶）的候选 */
function isNamedCandidate(candidate: CandidateSummary): boolean {
  return candidate.bucket === "exact" || candidate.bucket === "alias";
}

/**
 * 方案落库前的收口：助手把搭配结果与核验结论说清楚（模型零参与的模板叙述）。
 * 点名相关只说已经确定的事：进了方案的点名件说「已优先采用」；目录里没有可用条目的如实说明没用上；
 * 修订时点名了「已有硬件」类别里的型号，说明这类硬件不计入购置清单。
 */
function narrateResult(
  emit: (payload: RigEvent) => void,
  runId: string,
  proposal: DesignProposal,
  outcome: DesignGenerationOrchestration,
  modelConfigured: boolean,
  /** 本轮修订指令是否点了名型号（创建流程不传：已有硬件在复述目标时已经说明） */
  instructionNamesModel = false,
): void {
  emit({
    runId,
    type: "message",
    text: narrateComposition({ proposal, modelConfigured, usedModelPath: outcome.usedModelPath }),
  });
  const namedCandidates = outcome.pool.filter(isNamedCandidate);
  const namedIds = new Set(namedCandidates.map((candidate) => candidate.canonicalId));
  const adoptedNote = narrateNamedAdopted(
    proposal.items
      .filter((item) => item.catalogId !== undefined && namedIds.has(item.catalogId))
      .map((item) => ({ category: item.category, label: item.displayName ?? item.label })),
  );
  if (adoptedNote) emit({ runId, type: "message", text: adoptedNote });
  // 用户点名了目录里没有的型号：如实说明这次没用上（不悄悄换成别的型号）
  const unavailableNote = narrateUnavailableNamed(outcome.unavailableNamed);
  if (unavailableNote) emit({ runId, type: "message", text: unavailableNote });
  if (instructionNamesModel) {
    // 方案里没有某个类别 = 这一类按已有硬件沿用；点名了这一类里的型号要说清楚它不进清单
    const presentCategories = new Set(proposal.items.map((item) => item.category));
    const namedExisting = [...new Set(namedCandidates.map((candidate) => candidate.category))]
      .filter((category) => !presentCategories.has(category))
      .flatMap((category) => {
        const candidate = namedCandidates.find((item) => item.category === category);
        return candidate ? [{ category, label: candidate.name }] : [];
      });
    const existingNote = narrateNamedExisting(namedExisting);
    if (existingNote) emit({ runId, type: "message", text: existingNote });
  }
  emit({ runId, type: "message", text: narrateValidation(proposal, outcome.repairs) });
}

/** 用户语句里是否点了名型号（字母 + 至少 3 位数字的短语） */
function namesAnyModel(queries: readonly string[]): boolean {
  return queries.some((query) => modelLikePhrases(query).length > 0);
}

/** Runtime 判定不可回答（池空 / 候选不足 / grounding 阻断）：如实转为追问，绝不硬凑 */
function unanswerableQuestion(outcome: DesignGenerationOrchestration): string {
  if (outcome.status === "empty_pool") {
    return "目录中暂时没有通过质量门的候选（verified/supported），不能凑出可信方案。可以先放宽预算、换个说法重试，或进入高级 DIY 手动选件；也可以在目录审核流程中补充证据后再来。";
  }
  if (outcome.status === "insufficient") {
    return `以下类别没有通过质量门的目录候选：${outcome.missingCategories.join("、")}。方案不会用资料不足的型号凑数；可补充证据后重试，或进入高级 DIY 自行补齐该类别。`;
  }
  return "方案存在无法回溯来源的主张，已被验证器阻止。请稍后重试或调整目标。";
}

/**
 * 给方案挂中文展示名（展示层，label 不改）。
 * 读库路径由 design-repository 的 mapProposal 挂过一次，这里覆盖"生成后直接返回"的内存路径；
 * 重复挂载幂等——decorateProposalItems 只认 catalogId，不看已有展示字段。
 */
function decorateProposal(proposal: DesignProposal): DesignProposal {
  return { ...proposal, items: decorateProposalItems(proposal.items) };
}

/** 修订轮审计（M1）：before/instruction/model/merged + 字段清单整体落 agent_event_log */
function emitRevisionMerged(
  emitRig: (payload: RigEvent) => void,
  runId: string,
  instruction: string,
  before: StructuredIntent,
  model: StructuredIntent,
  merge: RevisionMergeResult,
): void {
  emitRig({
    type: "revision_merged",
    runId,
    instruction,
    beforeIntent: before,
    modelIntent: model,
    mergedIntent: merge.intent,
    changedFields: [...merge.changedFields],
    rejectedFields: [...merge.rejectedFields],
  });
}

function fieldLabels(fields: IntentField[]): string {
  return fields.map((field) => INTENT_FIELD_LABELS[field] ?? field).join("、");
}

function recentUserMessages(requestId: string, limit = 6): string[] {
  return listAgentEventLog(requestId)
    .filter((entry) => entry.payload.type === "user_message")
    .map((entry) => (entry.payload as { type: "user_message"; text: string }).text.trim())
    .filter(Boolean)
    .slice(-limit);
}

const OFFLINE_CONSULTATION_FALLBACK = {
  summary:
    "当前未接入在线 AI 问答模型，我可以直接按本地目录帮你出配置并核验兼容。\n告诉我你的预算和主要用途（如 2K 游戏、视频剪辑、本地 AI 部署），我会立刻为你搭配一套方案。",
  actions: ["告诉我预算和主要用途，开始生成方案"],
};

/**
 * 统一硬件问答 / 无关话题引导通道（只读、不改方案）：
 * - 明显无关话题直接礼貌引导回电脑硬件与装机，不浪费 LLM 调用；
 * - 配置了大模型时走 qa-v1 回答硬件对比/帧率/瓶颈/显存/方案质疑/模型说明；
 * - 未配置或 LLM 失败时返回 answered: false，由调用方决定确定性兜底文案。
 */
async function runHardwareQaTurn(input: {
  runId: string;
  question: string;
  proposal: DesignProposal | null;
  intent: StructuredIntent | null;
  recentMessages: readonly string[];
  deterministicDraft: string | null;
  llmConfig: LlmConfig | null;
  emitRig: (payload: RigEvent) => void;
  events: AgentEvent[];
}): Promise<{ answered: boolean; summary: string | null }> {
  const { runId, question, proposal, intent, recentMessages, deterministicDraft, llmConfig, emitRig, events } = input;
  if (isClearlyOffTopic(question)) {
    events.push(event(runId, "understanding", "started", "正在理解你的输入。"));
    events.push(event(runId, "understanding", "completed", "这是与电脑硬件无关的话题，保持当前状态。"));
    emitRig({ type: "phase", runId, phase: "understanding", message: "这是与电脑硬件无关的话题，保持当前状态。" });
    emitRig({
      type: "answer",
      runId,
      summary: OFF_TOPIC_REDIRECT_ANSWER.summary,
      actions: [...OFF_TOPIC_REDIRECT_ANSWER.actions],
    });
    return { answered: true, summary: OFF_TOPIC_REDIRECT_ANSWER.summary };
  }
  if (!llmConfig) {
    return { answered: false, summary: null };
  }
  const qaStartedAt = now();
  emitRig({
    type: "tool_call",
    runId,
    tool: "answer_hardware_qa",
    state: "running",
    detail: "正在结合硬件知识与当前方案整理回答。",
    resultIds: [],
    startedAt: qaStartedAt,
    finishedAt: null,
  });
  const result = await withLlmDeadline(
    answerHardwareQuestionWithLlm({
      question,
      modelName: llmConfig.model,
      proposal,
      intent,
      recentMessages,
      deterministicDraft,
      config: llmConfig,
      thinking: "disabled",
      maxTokens: 1200,
    }),
    LLM_FAIL("硬件问答看门狗超时，已改用基础说明回答。"),
    llmConfig,
  );
  if (!result.ok) {
    console.warn("[design] AI 硬件问答未成功：", result.reason);
    emitRig({
      type: "tool_call",
      runId,
      tool: "answer_hardware_qa",
      state: "error",
      detail: STEP_FAILURE_TEXT.hardware_qa,
      resultIds: [],
      startedAt: qaStartedAt,
      finishedAt: now(),
    });
    return { answered: false, summary: null };
  }
  const qa = result.data;
  emitRig({
    type: "tool_call",
    runId,
    tool: "answer_hardware_qa",
    state: "done",
    detail: qa.offTopic ? "已礼貌引导回电脑硬件与装机话题。" : "已整理硬件解答。",
    resultIds: [],
    startedAt: qaStartedAt,
    finishedAt: now(),
  });
  const fallbackActions = proposal
    ? ["直接说想调整的配件或预算"]
    : ["告诉我预算和用途，让我出一套完整配置"];
  const actions = qa.suggestedActions.length > 0 ? qa.suggestedActions : fallbackActions;
  events.push(event(runId, "understanding", "started", "正在理解你的硬件问题。"));
  events.push(event(runId, "understanding", "completed", qa.offTopic ? "已礼貌引导回装机话题。" : "已回答硬件问题，未改动方案。"));
  emitRig({ type: "answer", runId, summary: qa.answer, actions });
  return { answered: true, summary: qa.answer };
}

/**
 * 混合建议层（hybrid-llm-advice 计划 Task 3）：正式方案生成并完成兼容检查后调用。
 * 建议失败只留 error 事件并返回空数组，绝不阻断、不修改正式方案——
 * 返回值只允许整体附加到 proposal.experienceAdvice，禁止映射成 proposal.items。
 */
async function requestExperienceAdvice(input: {
  runId: string;
  intent: StructuredIntent;
  proposal: DesignProposal;
  candidates: readonly CandidateSummary[];
  config: LlmConfig;
  emit: (payload: RigEvent) => void;
}): Promise<ExperienceAdviceItem[]> {
  const startedAt = now();
  input.emit({
    type: "tool_call", runId: input.runId, tool: "generate_advice", state: "running",
    detail: "正在整理经验建议（不参与正式方案）。", resultIds: [], startedAt, finishedAt: null,
  });
  const result = await generateExperienceAdvice({
    intent: input.intent,
    proposal: {
      title: input.proposal.title,
      budgetCents: input.proposal.budgetCents,
      items: input.proposal.items.map((item) => ({ category: item.category, label: item.label })),
      compatibility: input.proposal.compatibility,
    },
    candidates: input.candidates,
    config: input.config,
    maxTokens: 1000,
  });
  if (!result.ok) {
    // 原始原因只进服务器日志：时间线上是统一说法（STEP_FAILURE_TEXT）
    console.warn("[design] 经验建议未生成：", result.reason);
    input.emit({
      type: "tool_call", runId: input.runId, tool: "generate_advice", state: "error",
      detail: STEP_FAILURE_TEXT.advice, resultIds: [], startedAt, finishedAt: now(),
    });
    return [];
  }
  input.emit({
    type: "tool_call", runId: input.runId, tool: "generate_advice", state: "done",
    detail: result.data.length > 0
      ? `已整理 ${result.data.length} 条经验建议；提到的库外产品需要你自行核实。`
      : "这次没有需要补充的经验建议。",
    resultIds: [], startedAt, finishedAt: now(),
  });
  return result.data;
}

/**
 * 非阻塞参考价任务（规格 v1 §价格，独立估算层）：按类别估算参考价 → 落库 → 事件推送。
 * 只写入 proposal.referencePrices，绝不触碰 items.priceCents；失败静默（用户只看到无参考价）。
 */
async function requestAndPushReferencePrices(input: {
  requestId: string;
  runId: string;
  proposal: DesignProposal;
  config: LlmConfig;
  emit: (payload: RigEvent) => void;
}): Promise<void> {
  const startedAt = now();
  input.emit({
    type: "tool_call", runId: input.runId, tool: "generate_reference_prices", state: "running",
    detail: "正在估算参考价（估算值，不替代真实报价）。", resultIds: [], startedAt, finishedAt: null,
  });
  const result = await generateReferencePrices({
    items: input.proposal.items.map((item) => ({ category: item.category, label: item.label })),
    budgetCents: input.proposal.budgetCents,
    config: input.config,
    maxTokens: 800,
  });
  if (!result.ok || result.data.length === 0) {
    if (!result.ok) console.warn("[design] 参考价未估算出来：", result.reason);
    input.emit({
      type: "tool_call", runId: input.runId, tool: "generate_reference_prices",
      state: result.ok ? "done" : "error",
      detail: result.ok ? "这次没有估算出参考价。" : STEP_FAILURE_TEXT.reference_price,
      resultIds: [], startedAt, finishedAt: now(),
    });
    return;
  }
  // 类别去重 + 预算守卫：同类只留第一条；单件参考价高于整机预算的丢弃
  // （错值比缺字段危险——与预算明显矛盾的估算没有展示价值）
  const seen = new Set<string>();
  const prices = guardReferencePrices(
    result.data.filter((price) => {
      if (seen.has(price.category)) return false;
      seen.add(price.category);
      return true;
    }),
    input.proposal.budgetCents,
  );
  updateDesignProposalReferencePrices(input.proposal.id, prices);
  input.emit({
    type: "reference_prices",
    runId: input.runId,
    proposalId: input.proposal.id,
    prices,
  });
}

/**
 * 非阻塞建议任务（M6 异步化）：后台跑 advice → 落库 → 经 advice 事件推送。
 * 看门狗保证必然 settle；失败只留事件（正式方案与接受路径零感知）。
 */
function startAsyncAdvice(input: {
  requestId: string;
  runId: string;
  proposal: DesignProposal;
  intent: StructuredIntent;
  candidates: readonly CandidateSummary[];
  config: LlmConfig;
  emit: (payload: RigEvent) => void;
}): void {
  void (async () => {
    const advice = await requestExperienceAdvice({
      runId: input.runId,
      intent: input.intent,
      proposal: input.proposal,
      candidates: input.candidates,
      config: input.config,
      emit: input.emit,
    });
    if (advice.length > 0) {
      updateDesignProposalAdvice(input.proposal.id, advice);
      input.emit({
        type: "advice",
        runId: input.runId,
        proposalId: input.proposal.id,
        advice,
      });
    }
    await requestAndPushReferencePrices(input);
  })().catch((error) => {
    // 后台建议的任何意外都不允许波及主流程
    console.error("[api/design] 后台建议失败：", error);
  });
}

export async function createDesignRequest(
  input: unknown,
  options: { onStarted?: (requestId: string) => void } = {},
): Promise<DesignResult> {
  const data = designRequestInputSchema.parse(input);
  const requestId = randomUUID();
  const timestamp = now();

  // run 与富事件发射器先行（agent-ui P1）：意图解析的模型调用也实时留痕
  const { run, events } = createRun(requestId);
  const runId = run.id;
  const emit = createRigEmitter(requestId);
  emit(runId, { type: "user_message", runId, text: data.rawInput });

  // 意图理解：配了 LLM 用模型（失败自动降级），没配直接走本地规则——两条路都如实告知用户
  const llmConfig = resolveLlmConfigFromEnv();
  emit(runId, {
    type: "run_started",
    runId,
    model: llmConfig?.model ?? "rule-engine",
    promptVersion: CATALOG_SELECTION_PROMPT_VERSION,
  });
  // 规则基线先落库（agent-ui P3）：LLM 理解期间请求行已存在，会话页与事件流可立即订阅
  let intent = parseDesignIntent(data);
  let intentNote = "本地规则理解目标（未配置大模型）。";
  let llmFollowup: string | undefined;
  let inferredBudgetReason: string | null = null;
  const request: DesignRequest = {
    id: requestId,
    rawInput: data.rawInput,
    intent,
    status: intentNeedsInput(intent) ? "needs_input" as const : "generating" as const,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  saveDesignRequest(request);
  options.onStarted?.(requestId);
  // 首轮三路分流：纯硬件咨询或无关话题直接走问答通道，不误导进"先聊聊预算吧"追问或强行出方案
  if (isPureConsultationInput(data.rawInput, data.budgetCents ?? null)) {
    if (request.status !== "needs_input") {
      updateDesignRequestIntent(requestId, intent, "needs_input");
    }
    emit(runId, { type: "phase", runId, phase: "understanding", message: "正在理解你的硬件咨询。" });
    const qaResult = await runHardwareQaTurn({
      runId,
      question: data.rawInput,
      proposal: null,
      intent,
      recentMessages: [data.rawInput],
      deterministicDraft: null,
      llmConfig,
      emitRig: (payload) => emit(runId, payload),
      events,
    });
    if (!qaResult.answered) {
      events.push(event(run.id, "understanding", "completed", "已提示当前问答能力边界，等待用户提供预算和用途。"));
      emit(runId, {
        type: "answer",
        runId,
        summary: OFFLINE_CONSULTATION_FALLBACK.summary,
        actions: [...OFFLINE_CONSULTATION_FALLBACK.actions],
      });
    }
    emit(runId, { type: "run_completed", runId, status: "ok" });
    run.status = "completed";
    run.completedAt = now();
    saveAgentRun(run);
    return {
      request: { ...request, intent, status: "needs_input" as const },
      proposal: null,
      run,
      changes: [],
      versions: [],
    };
  }
  if (llmConfig) {
    const intentStartedAt = now();
    emit(runId, {
      type: "tool_call", runId, tool: "parse_intent", state: "running",
      detail: "正在理解预算、用途与偏好。", resultIds: [], startedAt: intentStartedAt, finishedAt: null,
    });
    const llmResult = await withLlmDeadline(
      parseIntentWithLlm({
        rawInput: data.rawInput,
        explicitBudgetYuan: data.budgetCents !== null && data.budgetCents !== undefined ? data.budgetCents / 100 : null,
        config: llmConfig,
        // M5 评测结论（data/evals/intent-report.json）：关思考质量持平（预算 96.7%=96.7%、F1 97.1 vs 95.4）、延迟降 3 倍（1.9s vs 5.7s）——意图通道不值得思考
        thinking: "disabled",
        maxTokens: 1500,
      }),
      LLM_FAIL("意图解析看门狗超时，已用本地规则理解目标。"),
      llmConfig,
    );
    if (llmResult.ok) llmFollowup = llmResult.followupQuestion;
    if (llmResult.ok) {
      intent = llmResult.data;
      const recYuan = llmResult.recommendedBudgetYuan ?? null;
      if (
        intent.budgetCents === null &&
        intent.useCases.length > 0 &&
        recYuan !== null &&
        recYuan >= 2_000 &&
        recYuan <= 100_000
      ) {
        intent = { ...intent, budgetCents: Math.round(recYuan * 100) };
        inferredBudgetReason = llmResult.recommendedBudgetReason ?? "按你描述的性能与场景目标反推的合理档位";
        intentNote = `已理解需求，并按目标性能估算参考预算约 ${Math.round(recYuan).toLocaleString("zh-CN")} 元。`;
        llmFollowup = undefined;
      } else {
        intentNote = "已理解预算、用途与偏好。";
      }
      emit(runId, {
        type: "tool_call", runId, tool: "parse_intent", state: "done",
        detail: intentNote, resultIds: [], startedAt: intentStartedAt, finishedAt: now(),
      });
      updateDesignRequestIntent(requestId, intent, intentNeedsInput(intent) ? "needs_input" : "generating");
    } else {
      // 原始原因只进服务器日志：时间线上是统一说法（STEP_FAILURE_TEXT）
      console.warn("[design] AI 理解目标未成功：", llmResult.reason);
      intentNote = STEP_FAILURE_TEXT.intent;
      emit(runId, {
        type: "tool_call", runId, tool: "parse_intent", state: "error",
        detail: intentNote, resultIds: [], startedAt: intentStartedAt, finishedAt: now(),
      });
    }
  }

  events.push(event(run.id, "understanding", "started", "正在理解预算、用途和外观偏好。"));
  events.push(event(run.id, "understanding", "completed", intentNote));
  emit(runId, { type: "phase", runId, phase: "understanding", message: intentNote });
  const finalRequest: DesignRequest = { ...request, intent, status: intentNeedsInput(intent) ? "needs_input" : "generating" };
  if (intentNeedsInput(intent)) {
    const safeLlmFollowup =
      llmFollowup && !(hasExplicitNoAppearance(intent, data.rawInput) && /外观|颜值/.test(llmFollowup))
        ? llmFollowup
        : undefined;
    const followup = safeLlmFollowup ?? followupQuestionFor(intent, data.rawInput);
    events.push(event(run.id, "question", "waiting", followup));
    emit(runId, { type: "question", runId, message: followup });
    emit(runId, { type: "run_completed", runId, status: "needs_input" });
    run.status = "completed";
    run.completedAt = now();
    saveAgentRun(run);
    return { request: finalRequest, proposal: null, run, changes: [], versions: [] };
  }
  // 助手发言：先复述目标与预算打法，再开始搭配（内容全部来自意图与档位表，不猜价格）
  emit(runId, { type: "message", runId, text: narrateGoal(intent, { inferredBudgetReason }) });
  const budgetPlan = narrateBudgetPlan(intent);
  if (budgetPlan) emit(runId, { type: "message", runId, text: budgetPlan });
  events.push(event(run.id, "retrieving", "started", "正在检索目录和已核验规格。"));
  const outcome = await runAgentGeneration({
    requestId,
    intent,
    runId,
    // M2 分桶召回：原始目标里的型号短语激活 exact/alias 桶
    modelQueries: [data.rawInput],
    llmConfig,
    emit: (payload) => emit(runId, payload),
  });
  recordGenerationOutcome(events, run.id, outcome, Boolean(llmConfig));

  const proposal = outcome.proposal;
  if (!proposal) {
    // Runtime 判定不可回答（池空 / 候选不足 / grounding 阻断）：如实转为追问，绝不硬凑
    const questionMessage = unanswerableQuestion(outcome);
    events.push(event(run.id, "question", "waiting", questionMessage));
    emit(runId, { type: "question", runId, message: questionMessage });
    emit(runId, { type: "run_completed", runId, status: outcome.status });
    run.status = "completed";
    run.completedAt = now();
    saveAgentRun(run);
    return { request, proposal: null, run, changes: [], versions: [] };
  }

  events.push(event(run.id, "composing", "completed", `已生成 ${proposal.items.length} 个核心配件候选。`));
  events.push(event(run.id, "validating", "started", "正在自动检查主要硬件之间的兼容关系。"));
  events.push(event(run.id, "validating", "completed", proposal.compatibility.message));
  events.push(event(run.id, "validating", "completed", "候选、价格与兼容事实由本地目录、价格证据和规则引擎核验，模型不参与事实判断。"));
  // 混合建议层（蓝图 §5.4 非阻塞）：方案先落库返回，建议后台跑完经 advice 事件推送。
  // 建议绝不阻塞正式方案——创建响应不再等 advice 调用（约省 11s）。
  const finalProposal: DesignProposal = decorateProposal({ ...proposal, experienceAdvice: [] });
  events.push(event(run.id, "completed", "completed", "方案已准备好，可以接受、调整或进入高级 DIY。"));
  // 助手把结果说清楚：搭配了什么、价格有没有依据、核验结论如何（在方案卡出现之前）
  narrateResult((payload) => emit(runId, payload), runId, finalProposal, outcome, Boolean(llmConfig));

  saveDesignProposal(finalProposal);
  emit(runId, { type: "proposal", runId, proposalId: finalProposal.id, version: finalProposal.version, title: finalProposal.title });
  emit(runId, { type: "run_completed", runId, status: "ok" });
  run.proposalId = finalProposal.id;
  run.status = "completed";
  run.completedAt = now();
  saveAgentRun(run);
  request.status = "ready_to_review";
  request.updatedAt = now();
  updateDesignRequestStatus(request.id, request.status);
  if (llmConfig) {
    startAsyncAdvice({
      requestId,
      runId,
      proposal: finalProposal,
      intent,
      candidates: outcome.pool,
      config: llmConfig,
      emit: (payload) => emit(runId, payload),
    });
  }
  return { request: { ...request, intent, status: "ready_to_review" as const }, proposal: finalProposal, run, changes: [], versions: [finalProposal] };
}

export function getDesignResult(requestId: string): DesignResult | null {
  const request = findDesignRequest(requestId);
  if (!request) return null;
  const proposal = findLatestProposal(requestId) ?? null;
  const run = findRunForRequest(requestId);
  if (!run) return null;
  const changes = proposal
    ? diffProposals(findPreviousProposal(requestId, proposal.version) ?? null, proposal)
    : [];
  return { request, proposal, run, changes, versions: findProposals(requestId) };
}

export function acceptDesignProposal(proposalId: string, allowConflicts = false): { buildId: string; build: ReturnType<typeof getBuild> } {
  const proposal = findProposal(proposalId);
  if (!proposal) throw new Error("PROPOSAL_NOT_FOUND");
  if (proposal.acceptedBuildId) {
    const existing = getBuild(proposal.acceptedBuildId);
    if (existing) return { buildId: existing.id, build: existing };
  }
  if (proposal.compatibility.status === "conflict" && !allowConflicts) throw new Error("PROPOSAL_HAS_CONFLICT");
  const request = findDesignRequest(proposal.requestId);
  if (!request) throw new Error("DESIGN_REQUEST_NOT_FOUND");
  const build = createBuild({
    name: proposal.title,
    useCase: proposal.fitNotes.join("；").slice(0, 120),
    budgetCents: proposal.budgetCents,
  });
  for (const item of proposal.items) {
    // 字段质量层与证据引用随方案下传（内核恢复 Task A）：gateFieldQuality 由此真正生效
    addBuildItem(build.id, {
      category: item.category,
      label: item.label,
      spec: item.spec,
      source: item.catalogId ? `catalog:${item.catalogId}` : undefined,
      fieldQuality: Object.keys(item.fieldQuality).length > 0 ? item.fieldQuality : undefined,
      evidenceSourceIds: item.evidenceSourceIds.length > 0 ? item.evidenceSourceIds : undefined,
    });
  }
  const checked = checkBuild(build.id);
  markProposalAccepted(proposal.id, checked.build.id);
  updateDesignRequestStatus(request.id, "accepted");
  const run = findRunForRequest(request.id);
  if (run) {
    appendAgentEvent(event(run.id, "accepted", "completed", "你已接受这套方案，正式项目和自动检查结果已保存。"));
    // 富事件流：接受是主链终点 answered（agent-ui P1）
    const emitAccepted = createRigEmitter(request.id);
    emitAccepted(run.id, {
      type: "phase", runId: run.id, phase: "answered",
      message: "你已接受这套方案，正式项目和自动检查结果已保存。",
    });
  }
  return { buildId: checked.build.id, build: checked.build };
}

/**
 * 自然语言修订（M31）：双轨理解——LLM 优先（改写完整意图），失败/未配走本地规则
 * （预算调整 + 已有硬件两类）；都理解不了时创建"追问"运行并保留原方案，绝不硬猜。
 * 每次成功修订生成新版本方案（旧版标记 replaced，已接受的不动），并自动重新校验。
 */
export async function reviseDesign(requestId: string, instructionInput: unknown): Promise<DesignResult> {
  const { instruction } = designRevisionInputSchema.parse(instructionInput);
  const request = findDesignRequest(requestId);
  if (!request) throw new Error("DESIGN_REQUEST_NOT_FOUND");
  const latest = findLatestProposal(requestId) ?? null;
  const { run, events } = createRun(requestId);
  const runId = run.id;
  const rigEmit = createRigEmitter(requestId);
  const emitRig = (payload: RigEvent) => rigEmit(runId, payload);
  const llmConfig = resolveLlmConfigFromEnv();
  emitRig({ type: "user_message", runId, text: instruction });
  emitRig({
    type: "run_started", runId,
    model: llmConfig?.model ?? "rule-engine",
    // 修订运行的主调用是意图改写：promptVersion 标 revision（M3 registry 完整化）
    promptVersion: REVISION_PROMPT_VERSION,
  });

  let updatedIntent: StructuredIntent | null = null;
  let note = "";
  let fallbackReason = "";
  let inferredRevisionBudgetReason: string | null = null;
  // 用户语言的变化清单（如「预算调整为 4,000 元」）：助手复述给用户听
  let revisionChanges: string[] = [];
  // M3 快速路由：确定性分类器先决定走法——规则能处理不调模型，问句不重新生成
  const revisionRoute = latest ? classifyRevision(instruction) : "llm";
  if (latest && revisionRoute === "question") {
    // 硬件 / 方案问答与无关话题：绝不重新生成方案或推进版本号。
    // 先算确定性锚点事实（ExplainDraft），配了大模型时经 qa-v1 给出完整解答；
    // 未配置或模型失败时回落到原有确定性说明，保持离线与 E2E 零回退。
    const draft = buildExplainAnswer({ instruction, proposal: latest });
    const qaResult = await runHardwareQaTurn({
      runId,
      question: instruction,
      proposal: latest,
      intent: request.intent,
      recentMessages: recentUserMessages(requestId),
      deterministicDraft: draft ? renderAnswerDraft(draft) : null,
      llmConfig,
      emitRig,
      events,
    });
    if (qaResult.answered) {
      emitRig({ type: "run_completed", runId, status: "ok" });
      run.status = "completed";
      run.completedAt = now();
      saveAgentRun(run);
      return { request, proposal: latest, run, changes: [], versions: findProposals(requestId) };
    }
    const guidance = draft
      ? renderAnswerDraft(draft)
      : "这是说明类问题，不用改方案。每件配置的入选理由与取舍在「为什么这样搭配 / 取舍说明」里可展开查看；要调整配置直接说改哪里，例如「换成白色机箱」。";
    events.push(event(run.id, "understanding", "started", "正在理解你的问题。"));
    events.push(event(run.id, "question", "waiting", guidance));
    emitRig({ type: "phase", runId, phase: "understanding", message: "这是说明类问题，不重新生成方案。" });
    if (draft) {
      // 结构化回答卡（M6）：summary/actions 分离渲染，不冒充追问
      emitRig({ type: "answer", runId, summary: draft.summary, actions: [...draft.actions] });
    } else {
      emitRig({ type: "question", runId, message: guidance });
    }
    emitRig({ type: "run_completed", runId, status: "needs_input" });
    run.status = "completed";
    run.completedAt = now();
    saveAgentRun(run);
    return { request, proposal: latest, run, changes: [], versions: findProposals(requestId) };
  }
  if (!latest) {
    // 方案生成前的补充轮里若用户插问硬件知识或无关话题，先回答而不误当槽位追问
    if (isPureConsultationInput(instruction, null)) {
      emitRig({ type: "phase", runId, phase: "understanding", message: "正在结合上下文回答你的硬件问题。" });
      const qaResult = await runHardwareQaTurn({
        runId,
        question: instruction,
        proposal: null,
        intent: request.intent,
        recentMessages: recentUserMessages(requestId),
        deterministicDraft: null,
        llmConfig,
        emitRig,
        events,
      });
      if (!qaResult.answered) {
        emitRig({
          type: "answer",
          runId,
          summary: OFFLINE_CONSULTATION_FALLBACK.summary,
          actions: [...OFFLINE_CONSULTATION_FALLBACK.actions],
        });
      }
      emitRig({ type: "run_completed", runId, status: "ok" });
      run.status = "completed";
      run.completedAt = now();
      saveAgentRun(run);
      return { request, proposal: null, run, changes: [], versions: [] };
    }
    // needs_input 会话的补充目标（agent-ui P3）：
    // - 聚合所有历史 user_message，确保第 3 轮不会忘掉第 2 轮说过的用途；
    // - 配置了大模型时先调 LLM 理解补充，失败或未配置再回退规则修订 + 全文规则理解；
    // - 防死循环守卫：预算已知且已追问过（或用户明确说“随便/直接配/都行/不是说了吗”）时，
    //   不再反复追问，直接以“综合实用”生成均衡方案供用户微调。
    const mergeFollowupIntent = (base: StructuredIntent, next: StructuredIntent): StructuredIntent => ({
      budgetCents: next.budgetCents ?? base.budgetCents,
      useCases: [...new Set([...base.useCases, ...next.useCases])],
      appearance: [...new Set([...base.appearance, ...next.appearance])],
      existingParts: [...new Set([...base.existingParts, ...next.existingParts])],
      constraints: [...new Set([...base.constraints, ...next.constraints])],
      region: next.region || base.region,
    });

    const historyMessages = listAgentEventLog(requestId)
      .filter((entry) => entry.payload.type === "user_message")
      .map((entry) => (entry.payload as { type: "user_message"; text: string }).text.trim())
      .filter(Boolean);
    const combinedUserInput = [...new Set([request.rawInput.trim(), ...historyMessages, instruction.trim()].filter(Boolean))].join("；");

    let accumulated = request.intent;
    let followupFromLlm: string | undefined;

    if (llmConfig) {
      const followupStartedAt = now();
      emitRig({
        type: "tool_call", runId, tool: "parse_intent", state: "running",
        detail: "正在结合补充信息理解需求。", resultIds: [], startedAt: followupStartedAt, finishedAt: null,
      });
      const llmResult = await withLlmDeadline(
        parseIntentWithLlm({
          rawInput: combinedUserInput,
          explicitBudgetYuan: accumulated.budgetCents !== null ? accumulated.budgetCents / 100 : null,
          config: llmConfig,
          thinking: "disabled",
          maxTokens: 1500,
        }),
        LLM_FAIL("补充理解看门狗超时，已回退本地规则。"),
        llmConfig,
      );
      if (llmResult.ok) {
        accumulated = mergeFollowupIntent(accumulated, llmResult.data);
        followupFromLlm = llmResult.followupQuestion;
        const recYuan = llmResult.recommendedBudgetYuan ?? null;
        if (
          accumulated.budgetCents === null &&
          accumulated.useCases.length > 0 &&
          recYuan !== null &&
          recYuan >= 2_000 &&
          recYuan <= 100_000
        ) {
          accumulated = { ...accumulated, budgetCents: Math.round(recYuan * 100) };
          inferredRevisionBudgetReason =
            llmResult.recommendedBudgetReason ?? "按你描述的性能与场景目标反推的合理档位";
          followupFromLlm = undefined;
        }
        emitRig({
          type: "tool_call", runId, tool: "parse_intent", state: "done",
          detail: "已结合补充信息理解需求。", resultIds: [], startedAt: followupStartedAt, finishedAt: now(),
        });
        if (!intentNeedsInput(accumulated)) {
          updatedIntent = accumulated;
          note = inferredRevisionBudgetReason
            ? `已理解补充需求，并按目标性能估算参考预算约 ${Math.round(accumulated.budgetCents! / 100).toLocaleString("zh-CN")} 元。`
            : "已结合补充信息理解需求，开始搭配。";
        }
      } else {
        console.warn("[design] AI 理解补充未成功：", llmResult.reason);
        emitRig({
          type: "tool_call", runId, tool: "parse_intent", state: "error",
          detail: STEP_FAILURE_TEXT.intent, resultIds: [], startedAt: followupStartedAt, finishedAt: now(),
        });
      }
    }

    if (!updatedIntent) {
      const rules = reviseIntentWithRules(accumulated, instruction);
      if (rules.ok) {
        accumulated = mergeFollowupIntent(accumulated, rules.intent);
        revisionChanges = rules.changes;
        if (!intentNeedsInput(accumulated)) {
          updatedIntent = accumulated;
          note = `已理解补充：${rules.changes.join("；")}。`;
        }
      }
    }

    if (!updatedIntent) {
      const merged = parseDesignIntent({
        rawInput: combinedUserInput,
        budgetCents: accumulated.budgetCents,
        region: accumulated.region,
      });
      accumulated = mergeFollowupIntent(accumulated, merged);
      if (!intentNeedsInput(accumulated)) {
        updatedIntent = accumulated;
        note = "已理解补充，预算与用途齐了，开始搭配。";
      }
    }

    // 硬防死循环：预算已知且已追问过（或用户表示“直接配 / 不是说了吗 / 随便”）时不再反复追问
    if (
      !updatedIntent &&
      accumulated.budgetCents !== null &&
      (countAgentRuns(requestId) >= 2 || /已经说了|不是说了|说过|随便|直接配|都行|无所谓|没要求/.test(instruction))
    ) {
      accumulated = {
        ...accumulated,
        useCases: accumulated.useCases.length > 0 ? accumulated.useCases : ["综合实用"],
      };
      updatedIntent = accumulated;
      note = "已按你的预算与现有要求先给出一套均衡实用方案，后续可随时按具体用途微调。";
    }

    if (!updatedIntent) {
      // 哪怕仍缺字段，也先把新识别出来的字段落库，避免下一轮丢掉用户说过的信息
      updateDesignRequestIntent(requestId, accumulated, "needs_input");
      const safeLlmFollowup =
        followupFromLlm && !(hasExplicitNoAppearance(accumulated, combinedUserInput) && /外观|颜值/.test(followupFromLlm))
          ? followupFromLlm
          : undefined;
      const stillMissing = safeLlmFollowup ?? followupQuestionFor(accumulated, combinedUserInput);
      events.push(event(run.id, "question", "waiting", stillMissing));
      emitRig({ type: "question", runId, message: stillMissing });
      emitRig({ type: "run_completed", runId, status: "needs_input" });
      run.status = "completed";
      run.completedAt = now();
      saveAgentRun(run);
      return { request: { ...request, intent: accumulated }, proposal: null, run, changes: [], versions: [] };
    }
  } else if (llmConfig && revisionRoute === "llm") {
    const reviseStartedAt = now();
    emitRig({
      type: "tool_call", runId, tool: "revise_intent", state: "running",
      detail: "正在理解调整要求。", resultIds: [], startedAt: reviseStartedAt, finishedAt: null,
    });
    const llmResult = await withLlmDeadline(
      reviseIntentWithLlm({
        currentIntent: request.intent,
        instruction,
        context: buildConversationContext({
          requestId,
          turn: countAgentRuns(requestId) + 1,
          intent: request.intent,
          latestProposal: latest,
          userMessages: [instruction],
        }),
        config: llmConfig,
        maxTokens: 1200,
      }),
      LLM_FAIL("修订理解看门狗超时，已回退本地规则。"),
      llmConfig,
    );
    if (llmResult.ok) {
      // M1 合并守卫：模型只被允许改动用户明确触及的字段，漂移字段还原 before 值
      const merge = mergeRevisionIntent({ before: request.intent, instruction, modelIntent: llmResult.data });
      updatedIntent = merge.intent;
      note = "已理解调整要求。";
      if (merge.rejectedFields.length > 0) {
        note += `已忽略对未提及字段（${fieldLabels(merge.rejectedFields)}）的改动。`;
      }
      revisionChanges = merge.changedFields.length > 0 ? [`调整了${fieldLabels(merge.changedFields)}`] : [];
      emitRig({
        type: "tool_call", runId, tool: "revise_intent", state: "done",
        detail: "已理解调整要求。", resultIds: [], startedAt: reviseStartedAt, finishedAt: now(),
      });
      emitRevisionMerged(emitRig, runId, instruction, request.intent, llmResult.data, merge);
    } else {
      fallbackReason = llmResult.reason;
      // 原始原因只进服务器日志：时间线上是统一说法（STEP_FAILURE_TEXT）
      console.warn("[design] AI 理解修改未成功：", fallbackReason);
      emitRig({
        type: "tool_call", runId, tool: "revise_intent", state: "error",
        detail: STEP_FAILURE_TEXT.revision, resultIds: [], startedAt: reviseStartedAt, finishedAt: now(),
      });
    }
  }
  if (!updatedIntent) {
    const rules = reviseIntentWithRules(request.intent, instruction);
    if (rules.ok) {
      // 规则路径同样过合并守卫：审计口径统一（规则只改触达字段，通常无 rejected）
      const merge = mergeRevisionIntent({ before: request.intent, instruction, modelIntent: rules.intent });
      updatedIntent = merge.intent;
      revisionChanges = rules.changes;
      note = note
        ? `AI 理解修改这次没有成功，本地规则已理解调整：${rules.changes.join("；")}。`
        : `已理解调整：${rules.changes.join("；")}。`;
      emitRevisionMerged(emitRig, runId, instruction, request.intent, rules.intent, merge);
    }
  }

  if (!updatedIntent) {
    const capability = llmConfig
      ? "（AI 这次没理解这条调整；本地规则只能处理预算和已有硬件类调整）"
      : "（未配置大模型，本地规则只能处理预算和已有硬件类调整）";
    const misunderstoodMessage = `我没能理解这条调整："${instruction}"。${capability}你可以换个说法，或直接进入高级 DIY 修改。`;
    events.push(event(run.id, "understanding", "started", "正在理解你的调整要求。"));
    events.push(event(run.id, "question", "waiting", misunderstoodMessage));
    emitRig({ type: "phase", runId, phase: "understanding", message: "正在理解你的调整要求。" });
    emitRig({ type: "question", runId, message: misunderstoodMessage });
    emitRig({ type: "run_completed", runId, status: "needs_input" });
    run.status = "completed";
    run.completedAt = now();
    saveAgentRun(run);
    return { request, proposal: latest, run, changes: [], versions: findProposals(requestId) };
  }

  events.push(event(run.id, "understanding", "started", "正在理解你的调整要求。"));
  events.push(event(run.id, "understanding", "completed", note));
  events.push(event(run.id, "retrieving", "started", "正在检索目录和已核验规格。"));
  emitRig({ type: "phase", runId, phase: "understanding", message: note });
  // 助手先复述这次调整（若为按需求反推预算则透明说明）；预算或用途变了才重申预算打法
  emitRig({
    type: "message",
    runId,
    text: inferredRevisionBudgetReason
      ? narrateGoal(updatedIntent, { inferredBudgetReason: inferredRevisionBudgetReason })
      : narrateRevisionAccepted(revisionChanges),
  });
  const budgetOrUseChanged =
    updatedIntent.budgetCents !== request.intent.budgetCents ||
    updatedIntent.useCases.join("|") !== request.intent.useCases.join("|");
  const revisionBudgetPlan = budgetOrUseChanged ? narrateBudgetPlan(updatedIntent) : null;
  if (revisionBudgetPlan) emitRig({ type: "message", runId, text: revisionBudgetPlan });
  // M2 分桶召回：修订指令与已有部件里的型号短语激活 exact/alias 桶
  const version = nextProposalVersion(requestId);
  const outcome = await runAgentGeneration({
    requestId,
    intent: updatedIntent,
    runId,
    modelQueries: [instruction, ...updatedIntent.existingParts],
    llmConfig,
    emit: emitRig,
  });
  recordGenerationOutcome(events, run.id, outcome, Boolean(llmConfig));
  if (!outcome.proposal) {
    // 修订后候选不足 / 池空 / 核验阻断：保留原方案并如实告知（旧版本仍是有效的审阅对象）
    const questionMessage = unanswerableQuestion(outcome);
    events.push(event(run.id, "question", "waiting", questionMessage));
    emitRig({ type: "question", runId, message: questionMessage });
    emitRig({ type: "run_completed", runId, status: outcome.status });
    run.status = "completed";
    run.completedAt = now();
    saveAgentRun(run);
    return { request, proposal: latest, run, changes: [], versions: findProposals(requestId) };
  }
  const proposal = decorateProposal({ ...outcome.proposal, version });
  events.push(event(run.id, "composing", "completed", `已生成 ${proposal.items.length} 个核心配件候选。`));
  events.push(event(run.id, "validating", "started", "正在自动检查主要硬件之间的兼容关系。"));
  events.push(event(run.id, "validating", "completed", proposal.compatibility.message));
  events.push(event(run.id, "validating", "completed", "候选、价格与兼容事实由本地目录、价格证据和规则引擎核验，模型不参与事实判断。"));
  const revisionReadyMessage = `第 ${version} 版已就绪：可继续调整、接受，或进入高级 DIY。`;
  // 混合建议层（非阻塞）：新版本先落库返回，建议后台补齐
  const finalProposal: DesignProposal = { ...proposal, experienceAdvice: [] };
  events.push(event(run.id, "completed", "completed", revisionReadyMessage));
  // 助手把新版本说清楚：换了什么、价格有没有依据、核验结论如何（在方案卡出现之前）
  narrateResult(emitRig, runId, finalProposal, outcome, Boolean(llmConfig), namesAnyModel([instruction]));

  saveDesignProposal(finalProposal);
  markProposalsReplaced(requestId, finalProposal.id);
  emitRig({ type: "proposal", runId, proposalId: finalProposal.id, version: finalProposal.version, title: finalProposal.title });
  emitRig({ type: "run_completed", runId, status: "ok" });
  run.proposalId = finalProposal.id;
  run.status = "completed";
  run.completedAt = now();
  saveAgentRun(run);
  updateDesignRequestIntent(request.id, updatedIntent, "ready_to_review");
  if (llmConfig) {
    startAsyncAdvice({
      requestId,
      runId,
      proposal: finalProposal,
      intent: updatedIntent,
      candidates: outcome.pool,
      config: llmConfig,
      emit: emitRig,
    });
  }
  return {
    request: { ...request, intent: updatedIntent, status: "ready_to_review" as const },
    proposal: finalProposal,
    run,
    changes: diffProposals(latest, finalProposal),
    versions: findProposals(requestId),
  };
}
