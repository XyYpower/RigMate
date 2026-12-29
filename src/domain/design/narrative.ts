import type { DesignProposal, StructuredIntent } from "@/contracts/design";
import { BUILD_CATEGORY_LABELS } from "@/domain/build/category-labels";
import type { BuildItemCategory } from "@/domain/build/types";
import { budgetTargetTiers } from "./budget-tiers";
import { existingPartCategories } from "./revision";

/**
 * 助手叙述（对话式会话）：纯模板、模型零参与。
 *
 * 每句话只由意图、候选池、方案与核验结果拼出来，服务层在关键节点把它作为 message 事件发出，
 * 用户在时间线上直接读到的"助手说话"。诚实红线（DESIGN.md §1.5）：
 * - 不出现任何推测的价格数字——只说明价格有没有已审核证据；
 * - 资料不足不说成通过；有冲突必须说有冲突。
 */

type NarrativeIntent = Pick<
  StructuredIntent,
  "budgetCents" | "useCases" | "appearance" | "existingParts" | "constraints"
>;

function formatYuan(cents: number): string {
  return Math.round(cents / 100).toLocaleString("zh-CN");
}

/** 「A、B 和 C」 */
function joinPhrases(parts: readonly string[]): string {
  if (parts.length <= 1) return parts[0] ?? "";
  return `${parts.slice(0, -1).join("、")}和${parts.at(-1)!}`;
}

function itemName(item: DesignProposal["items"][number] | undefined): string | null {
  return item ? item.displayName ?? item.label : null;
}

/** 外观词与约束词由同一批关键词解析而来（「安静」同时进了外观与约束）：复述时只说一次 */
const CONSTRAINT_COVERED_BY_APPEARANCE: Record<string, RegExp> = {
  低噪音: /安静|静音|噪音/,
};

/** 目标已理解：把用户的话复述成一句可以核对的话；按需求反推预算时如实说明原因 */
export function narrateGoal(
  intent: NarrativeIntent,
  options?: { inferredBudgetReason?: string | null },
): string {
  const facts: string[] = [];
  if (options?.inferredBudgetReason && intent.budgetCents !== null) {
    if (intent.useCases.length > 0) facts.push(`用途是${joinPhrases(intent.useCases)}`);
    if (intent.appearance.length > 0) facts.push(`希望${joinPhrases(intent.appearance)}`);
    const constraints = intent.constraints.filter(
      (constraint) =>
        !intent.appearance.some((term) => CONSTRAINT_COVERED_BY_APPEARANCE[term]?.test(constraint)),
    );
    if (constraints.length > 0) facts.push(`另外${constraints.join("、")}`);
    const existingParts = joinPhrases(intent.existingParts);
    const existingSpacing = /^[a-z0-9]/i.test(existingParts) ? " " : "";
    const existing =
      intent.existingParts.length > 0 ? `已有的${existingSpacing}${existingParts}会沿用，不重复配置。` : "";
    const head = facts.length > 0 ? `明白：${facts.join("，")}。` : "明白。";
    return `${head}你没有限定预算，我按需求反推了一个参考预算约 ${formatYuan(intent.budgetCents)} 元（${options.inferredBudgetReason}），先给你搭配一套，之后随时可以按预算上下调整。${existing}`;
  }
  if (intent.budgetCents !== null) facts.push(`预算 ${formatYuan(intent.budgetCents)} 元`);
  if (intent.useCases.length > 0) facts.push(`用途是${joinPhrases(intent.useCases)}`);
  if (intent.appearance.length > 0) facts.push(`希望${joinPhrases(intent.appearance)}`);
  const constraints = intent.constraints.filter(
    (constraint) =>
      !intent.appearance.some((term) => CONSTRAINT_COVERED_BY_APPEARANCE[term]?.test(constraint)),
  );
  if (constraints.length > 0) facts.push(`另外${constraints.join("、")}`);
  // 型号以字母 / 数字开头时与中文之间留一个空格（「已有的 RTX 4060 显卡」），纯中文类别词不留
  const existingParts = joinPhrases(intent.existingParts);
  const existingSpacing = /^[a-z0-9]/i.test(existingParts) ? " " : "";
  const existing =
    intent.existingParts.length > 0 ? `已有的${existingSpacing}${existingParts}会沿用，不重复配置。` : "";
  const head = facts.length > 0 ? `明白：${facts.join("，")}。` : "明白。";
  return `${head}${existing}我现在开始搭配。`;
}

/** 档位 → 用户听得懂的档位词（目录 tier 1–10） */
const TIER_WORDS: ReadonlyArray<{ max: number; word: string }> = [
  { max: 2, word: "入门" },
  { max: 4, word: "主流" },
  { max: 6, word: "中端" },
  { max: 8, word: "中高端" },
  { max: 10, word: "高端" },
];

function tierWord(tier: number): string {
  return TIER_WORDS.find((entry) => tier <= entry.max)?.word ?? "中端";
}

/** 预算怎么落地：有预算时说明按档位搭配；没有预算（或先追问）返回 null。
 *  沿用已有的核心硬件不提档位（显卡不用买，就不说"显卡放在高端"） */
export function narrateBudgetPlan(
  intent: Pick<StructuredIntent, "budgetCents" | "useCases" | "existingParts">,
): string | null {
  const targets = budgetTargetTiers(intent);
  if (!targets || intent.budgetCents === null) return null;
  const existing = new Set(existingPartCategories(intent.existingParts));
  const gpu = existing.has("gpu") ? null : tierWord(targets.gpu);
  const cpu = existing.has("cpu") ? null : tierWord(targets.cpu);
  let plan: string;
  if (gpu && cpu) {
    plan =
      gpu === cpu
        ? `我会把显卡和处理器都放在${gpu}这个档位，其余配件围绕它们选兼容的。`
        : `我会把显卡放在${gpu}、处理器放在${cpu}这个档位，其余配件围绕它们选兼容的。`;
  } else if (gpu) {
    plan = `处理器沿用你已有的，我会把显卡放在${gpu}这个档位，其余配件围绕它选兼容的。`;
  } else if (cpu) {
    plan = `显卡沿用你已有的，我会把处理器放在${cpu}这个档位，其余配件围绕它选兼容的。`;
  } else {
    plan = "显卡和处理器都沿用你已有的，我只搭配其余配件。";
  }
  return `按这个预算，${plan}目录里有已审核价格的按价格算，没有的只按档位控制，不会猜价格。`;
}

export function narrateComposition(input: {
  proposal: Pick<DesignProposal, "items" | "budgetCents">;
  /** 本次运行是否配置了 AI（没配置就不必解释 AI 的事） */
  modelConfigured: boolean;
  /** AI 选件是否被实际采用（false = 已回退到目录排序） */
  usedModelPath: boolean;
}): string {
  const items = input.proposal.items;
  const core = (["gpu", "cpu"] as const)
    .map((category) => {
      const name = itemName(items.find((item) => item.category === category));
      return name ? `${BUILD_CATEGORY_LABELS[category]}「${name}」` : null;
    })
    .filter((entry): entry is string => entry !== null);
  const head = core.length > 0 ? `搭配好了：${core.join("配")}。` : `搭配好了：共 ${items.length} 件配件。`;

  const priced = items.filter((item) => item.priceBasis === "evidence").length;
  let priceNote: string;
  if (items.length > 0 && priced === items.length) {
    priceNote = "价格来自已审核证据，不是实时成交价。";
  } else if (priced > 0) {
    priceNote = "部分配件有已审核价格（非实时成交价），其余配件的价格需要你购买前核实。";
  } else if (input.proposal.budgetCents !== null) {
    priceNote = "这套配置暂时没有已审核价格，是按预算档位搭配的，下单前请核实价格。";
  } else {
    priceNote = "这套配置暂时没有已审核价格，下单前请核实价格。";
  }

  const fallbackNote =
    input.modelConfigured && !input.usedModelPath
      ? "AI 选件这次没有成功，我改用目录排序来搭配，同样经过规则核验。"
      : "";
  return head + priceNote + fallbackNote;
}

/** 一次被采纳的自动换件（与编排器的 SwapRecord 同形，领域层不依赖应用层类型） */
export type RepairNote = {
  category: BuildItemCategory;
  fromLabel: string;
  toLabel: string;
};

/** 核验结论：逐类计数如实列出，资料不足与阻断绝不并入「通过」；没有阻断时给出下一步 */
export function narrateValidation(
  proposal: Pick<DesignProposal, "compatibility">,
  repairs: readonly RepairNote[] = [],
): string {
  const { compatibility } = proposal;
  const total =
    compatibility.passCount + compatibility.warnCount + compatibility.blockCount + compatibility.unknownCount;
  const repairNote =
    repairs.length > 0
      ? `搭配时碰到冲突，我自动做了调整：${repairs
          .map((repair) => `${BUILD_CATEGORY_LABELS[repair.category]}「${repair.fromLabel}」换成「${repair.toLabel}」`)
          .join("；")}。`
      : "";
  if (total === 0) return `${repairNote}这套方案没有可核验的兼容项，购买前请确认。`;

  const facts: string[] = [];
  if (compatibility.passCount > 0) facts.push(`${compatibility.passCount} 项通过`);
  if (compatibility.warnCount > 0) facts.push(`${compatibility.warnCount} 项取舍提醒`);
  if (compatibility.unknownCount > 0) facts.push(`${compatibility.unknownCount} 项资料不足、需要你确认`);
  // 用词与方案卡一致：阻断 / 待留意（卡片把取舍提醒与资料不足合称待留意，这里分开说更诚实）
  if (compatibility.blockCount > 0) facts.push(`${compatibility.blockCount} 项阻断`);
  const checkNote =
    compatibility.passCount > 0
      ? `我核验了 ${total} 项兼容关系：${facts.join("，")}。`
      : `我核验了 ${total} 项兼容关系，${
          facts.length > 0 ? `目前有 ${facts.join("，")}。` : "目前没有能确认通过的项。"
        }`;
  if (compatibility.blockCount > 0) {
    return `${repairNote}${checkNote}还有 ${compatibility.blockCount} 项阻断没解决，需要先处理（逐项结论在「完整工作台」里）。`;
  }
  // 有资料不足时接受仍可行（只有阻断才拦），但要先提醒确认
  const callToAction =
    compatibility.unknownCount > 0
      ? "确认这些资料后可以接受这一版，或直接告诉我要调整的地方。"
      : "可以接受这一版，或直接告诉我要调整的地方。";
  return repairNote + checkNote + callToAction;
}

/** 调整已理解：changes 是用户语言的变化清单（如「预算调整为 4,000 元」） */
export function narrateRevisionAccepted(changes: readonly string[]): string {
  if (changes.length === 0) return "好的，我按新的要求重新搭配。";
  return `好的，${changes.join("；")}，我按这个重新搭配。`;
}

/** 被用户点名的条目（进了方案的，或落在"已有硬件"类别里的）：类别 + 给用户看的名字 */
export type NamedItemNote = {
  category: BuildItemCategory;
  label: string;
};

function joinNamedItems(items: readonly NamedItemNote[]): string {
  return items.map((item) => `${BUILD_CATEGORY_LABELS[item.category]}「${item.label}」`).join("、");
}

/** 点名的型号确实进了方案：说清楚是按点名选的（只说已经发生的事，不提前承诺） */
export function narrateNamedAdopted(items: readonly NamedItemNote[]): string | null {
  if (items.length === 0) return null;
  return `你点名的${joinNamedItems(items)}已优先采用。`;
}

/**
 * 修订时点了名"已有硬件"类别里的型号（已有显卡，又说"显卡用 RTX 4060"）：
 * 这类硬件不计入购置清单，型号不会进方案——必须如实说明，不能当没听见。
 */
export function narrateNamedExisting(items: readonly NamedItemNote[]): string | null {
  if (items.length === 0) return null;
  return `你提到的${joinNamedItems(items)}目前按你已有的硬件处理，这次没有计入购置清单。`;
}

/** 点名但目录里没有可用条目的型号：如实说明这次没用上，不悄悄换成别的 */
export function narrateUnavailableNamed(names: readonly string[]): string | null {
  if (names.length === 0) return null;
  return `你提到的${names.map((name) => `「${name}」`).join("")}在目录里没有可用的条目（未收录，或资料还不足以进方案），这次没有用上，先搭配了其他型号；想用的话可以在高级 DIY 里手动添加。`;
}

/** 助手的可失败步骤（与工具名解耦：服务层与前端各自映射到工具 id） */
export type AssistantStep =
  | "intent"
  | "selection"
  | "swap"
  | "revision"
  | "advice"
  | "reference_price"
  | "hardware_qa";

/** 各步骤没成功时的统一说法：服务层发事件与前端兜底（旧事件里存着原始报错）共用这一份 */
export const STEP_FAILURE_TEXT: Record<AssistantStep, string> = {
  intent: "AI 理解目标这次没有成功，已改用本地规则理解。",
  selection: "AI 选件这次没有成功，已改用目录排序来搭配。",
  swap: "AI 换件这次没有成功，已由规则继续寻找替换。",
  revision: "AI 理解修改这次没有成功，已改用本地规则理解。",
  advice: "经验建议这次没有生成，不影响方案。",
  reference_price: "参考价这次没有估算出来，不影响方案。",
  hardware_qa: "AI 硬件问答这次没有成功，已改用基础说明回答。",
};

/** 过程异常（按 errorCode）的用户说法；原始原因只留在事件的 fallback 与服务器日志里 */
export const ANOMALY_TEXT = {
  MODEL_FALLBACK: STEP_FAILURE_TEXT.selection,
  MODEL_DEADLINE: "AI 响应超时，已改用目录排序来搭配。",
  EMPTY_CANDIDATE_POOL: "目录里暂时没有通过资料核验的候选，这次没有生成方案。",
  GENERATION_UNKNOWN: "生成过程出现异常，这次没有生成方案。",
  PRICE_CLAIM_DOWNGRADED: "部分配件的价格缺少证据来源，已改为待核实。",
  GROUNDING_BLOCKED: "方案里有无法核实的内容，这次没有生成方案。",
  TOOL_UNAVAILABLE: "检索服务暂时不可用，这次没有生成方案。",
} as const;

export type AnomalyCode = keyof typeof ANOMALY_TEXT;

/** 事件里的 errorCode 是否有对应的用户说法（没有就原样显示 message） */
export function anomalyTextOf(errorCode: string | undefined, message: string): string {
  if (errorCode && Object.prototype.hasOwnProperty.call(ANOMALY_TEXT, errorCode)) {
    return ANOMALY_TEXT[errorCode as AnomalyCode];
  }
  return message;
}
