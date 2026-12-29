import { z } from "zod";
import { getAgentPrompt } from "@/application/agent/prompts/registry";
import type { DesignProposal, StructuredIntent } from "@/contracts/design";
import { BUILD_CATEGORY_LABELS } from "@/domain/build/category-labels";
import { completeJson, type LlmConfig, type LlmJsonResult } from "@/infra/llm/client";

/**
 * 硬件咨询与方案问答 LLM 通道（严格 JSON、只读、不改方案）。
 *
 * 与生成主链解耦：只负责回答问题并给出下一步建议动作，不产目录 ID、不改方案版本、不虚构核验价。
 */

export const HARDWARE_QA_PROMPT_VERSION = getAgentPrompt("hardware-qa").version;
const HARDWARE_QA_SYSTEM_PROMPT = getAgentPrompt("hardware-qa").system;

const hardwareQaSchema = z
  .object({
    answer: z.string().trim().min(1).max(2000),
    offTopic: z.boolean().default(false),
    suggestedActions: z.array(z.string().trim().min(1).max(40)).max(3).default([]),
  })
  .strict();

export type HardwareQaResult = z.infer<typeof hardwareQaSchema>;

export const OFF_TOPIC_REDIRECT_ANSWER: { summary: string; actions: string[] } = {
  summary:
    "我专注电脑硬件、装机搭配和性能评估，这类无关话题不太方便展开。\n如果你有硬件对比、预算搭配、本地 AI 显存需求或当前方案取舍的问题，随时直接问我。",
  actions: ["问一个硬件对比或性能问题", "告诉我预算和用途来生成方案"],
};

function formatPriceStatus(item: DesignProposal["items"][number], proposal: DesignProposal): string {
  if (
    item.priceBasis === "evidence" &&
    item.priceEstimateLowCents !== null &&
    item.priceEstimateHighCents !== null
  ) {
    const low = Math.round(item.priceEstimateLowCents / 100);
    const high = Math.round(item.priceEstimateHighCents / 100);
    return low === high ? `已审核参考价约 ¥${low}（非实时成交价）` : `已审核参考价 ¥${low}~¥${high}（非实时成交价）`;
  }
  const ref = proposal.referencePrices?.find((entry) => entry.category === item.category);
  if (ref) {
    return `价格待确认（AI估价 ~¥${Math.round(ref.priceCents / 100)}，仅供参考）`;
  }
  return "价格待确认（暂无已审核报价）";
}

function summarizeProposal(proposal: DesignProposal | null): string {
  if (!proposal) return "当前尚未生成方案。";
  const budgetText =
    proposal.budgetCents !== null ? `¥${Math.round(proposal.budgetCents / 100).toLocaleString("zh-CN")}` : "未指定";
  const itemLines = proposal.items.map((item) => {
    const cat = BUILD_CATEGORY_LABELS[item.category] ?? item.category;
    const name = item.displayName ?? item.label;
    const rationale = item.rationale ? `；理由：${item.rationale}` : "";
    return `- ${cat}：${name}（${formatPriceStatus(item, proposal)}${rationale}）`;
  });
  const compat = `兼容核验：${proposal.compatibility.status} — ${proposal.compatibility.message}（通过 ${proposal.compatibility.passCount}、冲突 ${proposal.compatibility.blockCount}、警告 ${proposal.compatibility.warnCount}、待核实/资料不足 ${proposal.compatibility.unknownCount}）`;
  return [`当前方案：《${proposal.title}》v${proposal.version}，预算：${budgetText}`, ...itemLines, compat].join("\n");
}

function summarizeIntent(intent: StructuredIntent | null): string {
  if (!intent) return "暂无已解析意图。";
  const parts: string[] = [];
  if (intent.budgetCents !== null) parts.push(`预算 ¥${Math.round(intent.budgetCents / 100).toLocaleString("zh-CN")}`);
  if (intent.useCases.length > 0) parts.push(`用途：${intent.useCases.join("、")}`);
  if (intent.appearance.length > 0) parts.push(`外观：${intent.appearance.join("、")}`);
  if (intent.existingParts.length > 0) parts.push(`已有硬件：${intent.existingParts.join("、")}`);
  if (intent.constraints.length > 0) parts.push(`约束：${intent.constraints.join("、")}`);
  return parts.length > 0 ? parts.join("；") : "尚未收集到明确预算或用途。";
}

export function buildHardwareQaPrompt(input: {
  question: string;
  modelName: string;
  proposal: DesignProposal | null;
  intent: StructuredIntent | null;
  recentMessages: readonly string[];
  deterministicDraft: string | null;
}): string {
  const recent = input.recentMessages.slice(-6).filter((msg) => msg.trim().length > 0);
  const sections: string[] = [
    `configuredModel：${input.modelName}`,
    `用户当前问题：${input.question.trim()}`,
    `用户当前需求摘要：${summarizeIntent(input.intent)}`,
    `最近用户发言（最多 6 条）：\n${recent.length > 0 ? recent.map((m, i) => `${i + 1}. ${m}`).join("\n") : "无"}`,
    `当前方案快照：\n${summarizeProposal(input.proposal)}`,
  ];
  if (input.deterministicDraft) {
    sections.push(`本地规则已核实的锚点事实（回答相关配件时须与此一致）：\n${input.deterministicDraft}`);
  }
  sections.push("请严格按系统规则返回 JSON：{ answer, offTopic, suggestedActions }。");
  return sections.join("\n\n");
}

export async function answerHardwareQuestionWithLlm(input: {
  question: string;
  modelName: string;
  proposal: DesignProposal | null;
  intent: StructuredIntent | null;
  recentMessages: readonly string[];
  deterministicDraft: string | null;
  config: LlmConfig;
  thinking?: "enabled" | "disabled";
  maxTokens?: number;
  fetchImpl?: (input: string, init: RequestInit) => Promise<Response>;
}): Promise<LlmJsonResult<HardwareQaResult>> {
  return completeJson({
    config: input.config,
    system: HARDWARE_QA_SYSTEM_PROMPT,
    user: buildHardwareQaPrompt({
      question: input.question,
      modelName: input.modelName,
      proposal: input.proposal,
      intent: input.intent,
      recentMessages: input.recentMessages,
      deterministicDraft: input.deterministicDraft,
    }),
    schema: hardwareQaSchema,
    thinking: input.thinking ?? "disabled",
    maxTokens: input.maxTokens ?? 1200,
    fetchImpl: input.fetchImpl,
  });
}
