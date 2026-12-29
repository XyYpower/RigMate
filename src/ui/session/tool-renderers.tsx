import type { TimelineItem } from "./session-state";
import { anomalyTextOf, STEP_FAILURE_TEXT, type AssistantStep } from "@/domain/design/narrative";

/**
 * 工具块渲染注册表（agent-ui-design §5.2，P2）。
 *
 * 借鉴 ZCode ToolCallBlocks：每类工具一个元数据条目（标签 + 状态行），
 * 统一外观由 ToolBlock 组件渲染（状态点 + 标签 + 摘要 + 可折叠命中明细）。
 */

export type ToolMeta = {
  label: string;
  /** 命中明细行的说明前缀；缺省用 "命中明细" */
  detailLabel?: string;
};

const TOOL_META: Record<string, ToolMeta> = {
  searchCatalog: { label: "检索目录", detailLabel: "命中型号" },
  searchEvidence: { label: "证据链核对", detailLabel: "证据来源" },
  runCompatibilityCheck: { label: "兼容性检查", detailLabel: "涉及规则" },
  parse_intent: { label: "AI 理解目标", detailLabel: "涉及型号" },
  select_catalog_candidates: { label: "AI 挑选型号", detailLabel: "选中型号" },
  propose_swap: { label: "AI 更换型号", detailLabel: "候选" },
  revise_intent: { label: "AI 理解修改" },
  answer_hardware_qa: { label: "硬件咨询" },
  // 非阻塞后台任务（方案落库后才到达）：注册后才不会落到「工具调用」兜底标签
  generate_advice: { label: "经验建议" },
  generate_reference_prices: { label: "参考价估算" },
};

const FALLBACK_META: ToolMeta = { label: "工具调用", detailLabel: "命中" };

export function toolMetaOf(tool: string): ToolMeta {
  return TOOL_META[tool] ?? FALLBACK_META;
}

/** 工具 id → 助手可失败步骤（统一说法见 STEP_FAILURE_TEXT） */
const TOOL_STEP: Record<string, AssistantStep> = {
  parse_intent: "intent",
  select_catalog_candidates: "selection",
  propose_swap: "swap",
  revise_intent: "revision",
  answer_hardware_qa: "hardware_qa",
  generate_advice: "advice",
  generate_reference_prices: "reference_price",
};

/** 工具块的摘要行：detail 已是面向用户的一句话（service 生成时保证） */
export function toolSummaryOf(item: Extract<TimelineItem, { kind: "tool" }>): string {
  if (item.state === "error") return failureTextOf(item);
  return item.detail || toolMetaOf(item.tool).label;
}

/**
 * 失败行的用户说法：新事件在源头已是友好短句；历史事件里存着原始报错（模型名、
 * JSON 解析原文等）——按步骤统一替换，原文只留在 title 供排查。
 */
export function failureTextOf(item: Extract<TimelineItem, { kind: "tool" }>): string {
  const step = TOOL_STEP[item.tool];
  return step ? STEP_FAILURE_TEXT[step] : "这一步没有成功，已用备用方式继续。";
}

/** 异常行的用户说法：有 errorCode 的用统一说法，其余原样（新事件的 message 已是用户语言） */
export function anomalyTextOfItem(item: Extract<TimelineItem, { kind: "anomaly" }>): string {
  return anomalyTextOf(item.errorCode, item.message);
}
