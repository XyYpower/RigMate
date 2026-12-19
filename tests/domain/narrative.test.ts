import { describe, expect, it } from "vitest";
import {
  anomalyTextOf,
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
import type { CompatibilitySummary, DesignProposal, StructuredIntent } from "@/contracts/design";

// 助手叙述（对话式会话）：模板纯函数——不编价格、资料不足不说成通过、有冲突必须说。

const intent = (overrides: Partial<StructuredIntent> = {}): StructuredIntent => ({
  budgetCents: 1_500_000,
  useCases: ["视频剪辑", "游戏"],
  appearance: ["白色"],
  existingParts: [],
  constraints: ["优先安静"],
  region: "中国大陆",
  ...overrides,
});

function item(
  category: DesignProposal["items"][number]["category"],
  label: string,
  priceBasis: "evidence" | "unknown",
): DesignProposal["items"][number] {
  return {
    category,
    label,
    spec: {},
    sourceLevel: "supported_catalog",
    qualityStatus: "supported",
    fieldQuality: {},
    evidenceSourceIds: [],
    priceEstimateLowCents: null,
    priceEstimateHighCents: null,
    priceBasis,
    rationale: "测试理由",
    confirmationRequired: false,
  };
}

function compat(overrides: Partial<CompatibilitySummary> = {}): CompatibilitySummary {
  return {
    status: "ok",
    message: "主要硬件组合通过自动校验。",
    blockCount: 0,
    warnCount: 0,
    unknownCount: 0,
    passCount: 12,
    ...overrides,
  };
}

describe("narrateGoal：复述目标", () => {
  it("预算、用途、外观偏好、已有硬件都说进来", () => {
    const text = narrateGoal(intent({ existingParts: ["电源"] }));
    expect(text).toContain("预算 15,000 元");
    expect(text).toContain("用途是视频剪辑和游戏");
    expect(text).toContain("希望白色");
    expect(text).toContain("优先安静");
    expect(text).toContain("已有的电源会沿用");
  });

  it("没有的信息不编：无预算时不出现预算字样", () => {
    const text = narrateGoal(intent({ budgetCents: null, useCases: [], appearance: [], constraints: [] }));
    expect(text).not.toContain("预算");
    expect(text).toContain("我现在开始搭配");
  });

  it("外观与约束表达同一件事（「安静」）时只说一次", () => {
    const text = narrateGoal(intent({ appearance: ["低噪音"], constraints: ["优先安静"] }));
    expect(text).toContain("希望低噪音");
    expect(text).not.toContain("优先安静");
  });

  it("已有硬件带型号时，型号与中文之间留一个空格", () => {
    expect(narrateGoal(intent({ existingParts: ["RTX 4060 显卡"] }))).toContain("已有的 RTX 4060 显卡会沿用");
    expect(narrateGoal(intent({ existingParts: ["电源"] }))).toContain("已有的电源会沿用");
  });
});

describe("narrateBudgetPlan：预算怎么落地", () => {
  it("用用户听得懂的档位词说明打法，并说明不猜价格", () => {
    const text = narrateBudgetPlan(intent())!;
    expect(text).toContain("显卡放在高端、处理器放在中高端");
    expect(text).toContain("不会猜价格");
    // 档位表是经验口径：句子里不出现任何价格数字
    expect(text).not.toMatch(/\d{3,}/);
  });

  it("没有预算就没有预算打法（预算缺失由意图阶段先追问）", () => {
    expect(narrateBudgetPlan(intent({ budgetCents: null }))).toBeNull();
  });

  it("沿用已有的核心硬件不提档位：显卡不用买，就不说「显卡放在高端」", () => {
    const gpuExisting = narrateBudgetPlan(intent({ existingParts: ["RTX 4060 显卡"] }))!;
    expect(gpuExisting).toContain("显卡沿用你已有的，我会把处理器放在中高端这个档位");
    expect(gpuExisting).not.toContain("显卡放在");
    const cpuExisting = narrateBudgetPlan(intent({ existingParts: ["处理器（已有）"] }))!;
    expect(cpuExisting).toContain("处理器沿用你已有的，我会把显卡放在高端这个档位");
    const bothExisting = narrateBudgetPlan(intent({ existingParts: ["显卡", "处理器"] }))!;
    expect(bothExisting).toContain("显卡和处理器都沿用你已有的，我只搭配其余配件");
    expect(bothExisting).toContain("不会猜价格");
    expect(bothExisting).not.toMatch(/\d{3,}/);
  });
});

describe("narrateComposition：搭配结果与价格依据", () => {
  const base = { proposal: { budgetCents: 1_500_000 }, modelConfigured: false, usedModelPath: false } as const;

  it("核心组合点名显卡与处理器，优先用中文展示名", () => {
    const text = narrateComposition({
      ...base,
      proposal: {
        budgetCents: 1_500_000,
        items: [item("gpu", "RTX 4070 SUPER", "evidence"), { ...item("cpu", "Ryzen 7 9700X", "evidence"), displayName: "锐龙 7 9700X" }],
      },
    });
    expect(text).toContain("显卡「RTX 4070 SUPER」配处理器「锐龙 7 9700X」");
  });

  it("全部有已审核价格：说明来源，并声明不是实时成交价", () => {
    const text = narrateComposition({
      ...base,
      proposal: { budgetCents: 1_500_000, items: [item("gpu", "A", "evidence"), item("cpu", "B", "evidence")] },
    });
    expect(text).toContain("价格来自已审核证据，不是实时成交价");
    expect(text).not.toContain("按预算档位搭配");
  });

  it("没有已审核价格：如实说按预算档位搭配、下单前核实，不出现任何价格数字", () => {
    const text = narrateComposition({
      ...base,
      proposal: { budgetCents: 1_500_000, items: [item("gpu", "A", "unknown"), item("cpu", "B", "unknown")] },
    });
    expect(text).toContain("暂时没有已审核价格");
    expect(text).toContain("按预算档位搭配");
    expect(text).toContain("核实价格");
    expect(text).not.toMatch(/[¥￥]|\d{3,}/);
  });

  it("部分有价格：说清楚其余需要核实，不说成全部有据", () => {
    const text = narrateComposition({
      ...base,
      proposal: { budgetCents: 1_500_000, items: [item("gpu", "A", "evidence"), item("cpu", "B", "unknown")] },
    });
    expect(text).toContain("部分配件有已审核价格");
    expect(text).toContain("其余配件的价格需要你购买前核实");
  });

  it("配置了 AI 但选件回退到目录排序时如实说明；没配置 AI 就不提 AI", () => {
    const proposal = { budgetCents: 1_500_000, items: [item("gpu", "A", "unknown")] };
    expect(narrateComposition({ proposal, modelConfigured: true, usedModelPath: false })).toContain("AI 选件这次没有成功");
    expect(narrateComposition({ proposal, modelConfigured: true, usedModelPath: true })).not.toContain("AI 选件这次没有成功");
    expect(narrateComposition({ proposal, modelConfigured: false, usedModelPath: false })).not.toContain("AI");
  });
});

describe("narrateValidation：核验结论", () => {
  it("全部通过：说通过，不提阻断或资料不足", () => {
    const text = narrateValidation({ compatibility: compat() });
    expect(text).toBe("我核验了 12 项兼容关系：12 项通过。可以接受这一版，或直接告诉我要调整的地方。");
  });

  it("资料不足只说成资料不足，绝不并入通过；接受前先提醒确认", () => {
    const text = narrateValidation({ compatibility: compat({ status: "unknown", passCount: 0, unknownCount: 2 }) });
    expect(text).toBe(
      "我核验了 2 项兼容关系，目前有 2 项资料不足、需要你确认。确认这些资料后可以接受这一版，或直接告诉我要调整的地方。",
    );
    expect(text).not.toContain("项通过");
  });

  it("仍有阻断：逐类计数并列出，并提示逐项结论在完整工作台", () => {
    const text = narrateValidation({
      compatibility: compat({ status: "conflict", passCount: 10, blockCount: 1, unknownCount: 1 }),
    });
    expect(text).toContain("10 项通过，1 项资料不足、需要你确认，1 项阻断");
    expect(text).toContain("还有 1 项阻断没解决");
    expect(text).toContain("完整工作台");
    expect(text).not.toContain("可以接受这一版");
  });

  it("自动换件用用户语言说明：类别 + 旧型号 → 新型号", () => {
    const text = narrateValidation(
      { compatibility: compat() },
      [{ category: "motherboard", fromLabel: "Z890 EXTREME", toLabel: "B650M MORTAR" }],
    );
    expect(text).toContain("搭配时碰到冲突，我自动做了调整：主板「Z890 EXTREME」换成「B650M MORTAR」。");
  });
});

describe("narrateRevisionAccepted / 失败说法", () => {
  it("复述这次调整；没有具体变化时也不编造", () => {
    expect(narrateRevisionAccepted(["预算调整为 4,000 元"])).toBe("好的，预算调整为 4,000 元，我按这个重新搭配。");
    expect(narrateRevisionAccepted([])).toBe("好的，我按新的要求重新搭配。");
  });

  it("点名相关只说已经确定的事：进了方案的说已优先采用；落在已有硬件类别里的说明不计入清单", () => {
    const items = [{ category: "gpu" as const, label: "RTX 4060" }];
    expect(narrateNamedAdopted([])).toBeNull();
    expect(narrateNamedAdopted(items)).toBe("你点名的显卡「RTX 4060」已优先采用。");
    expect(narrateNamedExisting([])).toBeNull();
    expect(narrateNamedExisting(items)).toBe("你提到的显卡「RTX 4060」目前按你已有的硬件处理，这次没有计入购置清单。");
  });

  it("点名但目录没有可用条目的型号：如实说明这次没用上，不悄悄换成别的", () => {
    expect(narrateUnavailableNamed([])).toBeNull();
    const text = narrateUnavailableNamed(["p200a"])!;
    expect(text).toContain("「p200a」在目录里没有可用的条目");
    expect(text).toContain("这次没有用上");
  });

  it("异常与失败按统一说法替换，原始原因不被拿来当用户文案", () => {
    expect(anomalyTextOf("MODEL_FALLBACK", "模型路径无可用输出（超时/守卫拒绝/空选择）")).toBe(STEP_FAILURE_TEXT.selection);
    // 没有 errorCode 的旧事件：原样显示（新事件的 message 已是用户语言）
    expect(anomalyTextOf(undefined, "旧事件文案")).toBe("旧事件文案");
    expect(anomalyTextOf("UNKNOWN_CODE", "旧事件文案")).toBe("旧事件文案");
  });
});
