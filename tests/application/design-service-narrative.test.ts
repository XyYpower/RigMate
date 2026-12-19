import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import type { RigEvent } from "@/contracts/agent-events";

// 助手叙述与去内部信息泄露（对话式会话）：
// 配置了 AI 但每次调用都失败——这是最容易把模型名、原始报错泄露到时间线的场景。
// 断言三件事：助手叙述按「目标 → 预算打法 → 搭配结果 → 核验结论」到达；修订走同一条
// 生成主路径；用户可见字段里没有原始报错，原始原因只留在审计字段（fallback.reason）。
const tempDir = mkdtempSync(join(tmpdir(), "rigmate-design-narrative-svc-"));
process.env.RIGMATE_DB_PATH = join(tempDir, "narrative-svc.db");
const RAW_REASON = "测试桩：模型路径禁用";

vi.mock("@/infra/llm/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/infra/llm/client")>();
  return {
    ...actual,
    resolveLlmConfigFromEnv: () => ({
      baseUrl: "https://gw.example.com/v1",
      apiKey: "sk-test",
      model: "test-model",
      timeoutMs: 1000,
    }),
    completeJson: async () => ({ ok: false as const, reason: RAW_REASON }),
  };
});

const { seedCatalogFixtureIntoDb } = await import("@/infra/catalog-import/fixture");
seedCatalogFixtureIntoDb();

const service = await import("@/application/design/service");
const { closeDatabase } = await import("@/infra/db/client");
const { listAgentEventLog } = await import("@/infra/db/repositories/agent-event-log-repository");
const { STEP_FAILURE_TEXT } = await import("@/domain/design/narrative");

afterAll(() => {
  closeDatabase();
  rmSync(tempDir, { recursive: true, force: true });
});

function payloadsOf(requestId: string): RigEvent[] {
  return listAgentEventLog(requestId).map((envelope) => envelope.payload);
}

/** 用户在时间线上直接读到的文字（不含 run_started 这类纯审计字段） */
function visibleTextOf(payload: RigEvent): string {
  switch (payload.type) {
    case "user_message":
    case "message":
      return payload.text;
    case "tool_call":
      return payload.detail;
    case "phase":
    case "anomaly":
    case "question":
      return payload.message;
    default:
      return "";
  }
}

function messagesOf(payloads: RigEvent[]): string[] {
  return payloads.filter((payload) => payload.type === "message").map((payload) => (payload.type === "message" ? payload.text : ""));
}

describe("助手叙述（AI 已配置但每次调用都失败）", () => {
  it("创建：叙述按 目标 → 预算打法 → 搭配结果 → 核验结论 到达，且先于方案卡", async () => {
    const result = await service.createDesignRequest({ rawInput: "2 万预算，白色海景房，剪辑和游戏" });
    expect(result.proposal).not.toBeNull();
    const payloads = payloadsOf(result.request.id);
    const messages = messagesOf(payloads);
    expect(messages).toHaveLength(4);
    expect(messages[0]).toContain("预算 20,000 元");
    expect(messages[0]).toContain("用途是视频剪辑和游戏");
    expect(messages[1]).toContain("按这个预算");
    expect(messages[2]).toContain("搭配好了");
    expect(messages[2]).toContain("价格来自已审核证据，不是实时成交价");
    // AI 选件回退到目录排序：如实说明
    expect(messages[2]).toContain("AI 选件这次没有成功");
    expect(messages[3]).toContain("我核验了");
    const firstMessage = payloads.findIndex((payload) => payload.type === "message");
    const proposalIndex = payloads.findIndex((payload) => payload.type === "proposal");
    expect(firstMessage).toBeGreaterThan(-1);
    expect(firstMessage).toBeLessThan(proposalIndex);
  });

  it("用户可见文字里没有原始报错、模型名与内部术语；原始原因留在审计字段", async () => {
    const result = await service.createDesignRequest({ rawInput: "2 万预算，剪辑和游戏" });
    const payloads = payloadsOf(result.request.id);
    const visible = payloads.map(visibleTextOf).join("\n");
    expect(visible).not.toContain(RAW_REASON);
    expect(visible).not.toContain("test-model");
    expect(visible).not.toContain("压缩池");
    expect(visible).not.toContain("质量达标");

    // 失败行是统一说法（按步骤），不是原始报错
    const expectedByTool: Record<string, string> = {
      parse_intent: STEP_FAILURE_TEXT.intent,
      select_catalog_candidates: STEP_FAILURE_TEXT.selection,
      revise_intent: STEP_FAILURE_TEXT.revision,
      generate_advice: STEP_FAILURE_TEXT.advice,
      generate_reference_prices: STEP_FAILURE_TEXT.reference_price,
    };
    const errors = payloads.filter((payload) => payload.type === "tool_call" && payload.state === "error");
    expect(errors.length).toBeGreaterThan(0);
    for (const error of errors) {
      if (error.type !== "tool_call") continue;
      expect(error.detail, error.tool).toBe(expectedByTool[error.tool]);
    }
    const anomaly = payloads.find((payload) => payload.type === "anomaly" && payload.errorCode === "MODEL_FALLBACK");
    expect(anomaly?.type === "anomaly" && anomaly.message).toBe(STEP_FAILURE_TEXT.selection);
    // 审计不丢：原始原因与模型名在 fallback 字段里
    expect(anomaly?.type === "anomaly" && anomaly.fallback?.reason).toContain("模型路径");
    expect(anomaly?.type === "anomaly" && anomaly.fallback?.from).toBe("test-model");
  });

  it("修订走同一条生成主路径：助手复述调整、说明新版本，相位与创建一致", async () => {
    const created = await service.createDesignRequest({ rawInput: "2 万预算，剪辑和游戏" });
    const before = payloadsOf(created.request.id).length;
    const revised = await service.reviseDesign(created.request.id, { instruction: "预算压到 4000" });
    expect(revised.proposal?.version).toBe(2);
    const payloads = payloadsOf(created.request.id).slice(before);
    const messages = messagesOf(payloads);
    expect(messages[0]).toBe("好的，预算调整为 4,000 元，我按这个重新搭配。");
    expect(messages[1]).toContain("按这个预算");
    expect(messages.at(-1)).toContain("我核验了");
    const visible = payloads.map(visibleTextOf).join("\n");
    expect(visible).not.toContain(RAW_REASON);
    expect(visible).not.toContain("test-model");
    // 主链相位齐全（received/screened 等机械相位由编排器自行发出，这里只看用户关心的四步；
    // 同相位的过程留痕（换件迭代）会再次出现同一相位，所以按首次出现去重）
    const mainChain = ["retrieved", "composed", "validated", "answered"];
    const phases = payloads.flatMap((payload) => (payload.type === "phase" ? [payload.phase] : []));
    expect([...new Set(phases)].filter((phase) => mainChain.includes(phase))).toEqual(mainChain);
    // 修订 run 以 run_completed 收口
    expect(payloads.filter((payload) => payload.type === "run_completed")).toHaveLength(1);
    expect(revised.request.intent.budgetCents).toBe(400_000);
  });

  it("修订没改预算或用途时不重复预算打法", async () => {
    const created = await service.createDesignRequest({ rawInput: "2 万预算，剪辑和游戏" });
    const before = payloadsOf(created.request.id).length;
    await service.reviseDesign(created.request.id, { instruction: "我已有电源" });
    const messages = messagesOf(payloadsOf(created.request.id).slice(before));
    expect(messages.some((text) => text.includes("按这个预算"))).toBe(false);
    expect(messages[0]).toContain("好的");
  });

  it("点名了目录里没有的型号：如实说明这次没用上，而不是悄悄换成别的；开搭前不做承诺", async () => {
    const result = await service.createDesignRequest({ rawInput: "2 万预算，剪辑和游戏，机箱要用 追风者 P200A" });
    expect(result.proposal).not.toBeNull();
    const payloads = payloadsOf(result.request.id);
    const messages = messagesOf(payloads);
    const noticeIndex = messages.findIndex((text) => text.includes("「P200A」在目录里没有可用的条目"));
    expect(noticeIndex).toBeGreaterThan(-1);
    // 说明夹在「搭配结果」与「核验结论」之间
    expect(messages[noticeIndex - 1]).toContain("搭配好了");
    expect(messages[noticeIndex + 1]).toContain("我核验了");
    // 没点名型号的请求：没有点名相关的说明
    const plain = await service.createDesignRequest({ rawInput: "2 万预算，剪辑和游戏" });
    const plainMessages = messagesOf(payloadsOf(plain.request.id));
    expect(plainMessages.some((text) => text.includes("没有可用的条目"))).toBe(false);
    expect(plainMessages.some((text) => text.includes("点名"))).toBe(false);
  });

  it("点名了目录里有的型号：方案用它，助手说明已优先采用", async () => {
    const result = await service.createDesignRequest({ rawInput: "2 万预算，剪辑和游戏，显卡用 RTX 4070 SUPER" });
    expect(result.proposal?.items.find((item) => item.category === "gpu")?.label).toContain("4070 SUPER");
    const messages = messagesOf(payloadsOf(result.request.id));
    const adoptedIndex = messages.findIndex((text) => text.includes("你点名的显卡「") && text.includes("已优先采用"));
    expect(adoptedIndex).toBeGreaterThan(-1);
    expect(messages[adoptedIndex - 1]).toContain("搭配好了");
    expect(messages[adoptedIndex + 1]).toContain("我核验了");
    expect(messages.some((text) => text.includes("没有可用的条目"))).toBe(false);
  });

  it("修订时点名了「已有硬件」类别里的型号：说明这类硬件不计入购置清单，不当没听见", async () => {
    const created = await service.createDesignRequest({ rawInput: "2 万预算，剪辑和游戏" });
    const before = payloadsOf(created.request.id).length;
    const revised = await service.reviseDesign(created.request.id, { instruction: "我已有显卡，是 RTX 4070 SUPER" });
    expect(revised.proposal?.items.some((item) => item.category === "gpu")).toBe(false);
    const messages = messagesOf(payloadsOf(created.request.id).slice(before));
    expect(messages.some((text) => text.includes("你提到的显卡「") && text.includes("目前按你已有的硬件处理"))).toBe(true);
    // 没点名型号的修订：没有这句
    const before2 = payloadsOf(created.request.id).length;
    await service.reviseDesign(created.request.id, { instruction: "我已有电源" });
    expect(
      messagesOf(payloadsOf(created.request.id).slice(before2)).some((text) => text.includes("目前按你已有的硬件处理")),
    ).toBe(false);
  });

  it("信息不足先追问：没有助手叙述，问题本身由 question 事件承载", async () => {
    const result = await service.createDesignRequest({ rawInput: "主要玩游戏" });
    expect(result.proposal).toBeNull();
    const payloads = payloadsOf(result.request.id);
    expect(messagesOf(payloads)).toEqual([]);
    expect(payloads.some((payload) => payload.type === "question")).toBe(true);
  });
});
