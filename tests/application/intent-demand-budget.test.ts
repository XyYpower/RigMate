import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import type { RigEvent } from "@/contracts/agent-events";
import type { LlmConfig } from "@/infra/llm/client";

const tempDir = mkdtempSync(join(tmpdir(), "rigmate-demand-budget-"));
process.env.RIGMATE_DB_PATH = join(tempDir, "demand-budget.db");

const mockCompleteJson = vi.fn();

vi.mock("@/infra/llm/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/infra/llm/client")>();
  return {
    ...actual,
    resolveLlmConfigFromEnv: () => ({
      baseUrl: "https://mock.example/v1",
      apiKey: "sk-mock",
      model: "glm-5.3-flash",
      timeoutMs: 3000,
    }),
    completeJson: async (options: Parameters<typeof actual.completeJson>[0]) => {
      const mocked = mockCompleteJson(options);
      if (mocked !== undefined) return mocked;
      return actual.completeJson(options);
    },
  };
});

const { seedCatalogFixtureIntoDb } = await import("@/infra/catalog-import/fixture");
seedCatalogFixtureIntoDb();

const { parseIntentWithLlm } = await import("@/application/design/intent-llm");
const { generateExperienceAdvice } = await import("@/application/design/advice-llm");
const { narrateGoal } = await import("@/domain/design/narrative");
const service = await import("@/application/design/service");
const { closeDatabase } = await import("@/infra/db/client");
const { listAgentEventLog } = await import("@/infra/db/repositories/agent-event-log-repository");

afterAll(() => {
  closeDatabase();
  rmSync(tempDir, { recursive: true, force: true });
});

const fakeConfig: LlmConfig = {
  baseUrl: "https://mock.example/v1",
  apiKey: "sk-mock",
  model: "glm-5.3-flash",
  timeoutMs: 3000,
};

function payloadsOf(requestId: string): RigEvent[] {
  return listAgentEventLog(requestId).map((envelope) => envelope.payload);
}

describe("意图与建议 schema 容错（杜绝 null / 空串导致误报失败）", () => {
  it("parseIntentWithLlm 兼容 followupQuestion:null/\"\"、region:null、字符串 budgetYuan 与 recommendedBudgetYuan", async () => {
    mockCompleteJson.mockReset();
    const res = await parseIntentWithLlm({
      rawInput: "直播打三角洲稳定 260 帧，你帮我配一台",
      explicitBudgetYuan: null,
      config: fakeConfig,
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    budgetYuan: null,
                    recommendedBudgetYuan: "15000",
                    recommendedBudgetReason: "2K 高刷直播稳 260 帧需要 X3D 处理器与带 NVENC 的中高端 N 卡",
                    followupQuestion: null,
                    useCases: ["直播", "游戏"],
                    appearance: null,
                    existingParts: [],
                    constraints: ["《三角洲行动》直播稳定 260 帧", ""],
                    region: "",
                  }),
                },
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.data.budgetCents).toBeNull();
      expect(res.data.region).toBe("中国大陆");
      expect(res.data.constraints).toEqual(["《三角洲行动》直播稳定 260 帧"]);
      expect(res.followupQuestion).toBeUndefined();
      expect(res.recommendedBudgetYuan).toBe(15000);
      expect(res.recommendedBudgetReason).toContain("NVENC");
    }
  });

  it("generateExperienceAdvice 兼容 productName:null/\"\" 但仍拒绝越权字段", async () => {
    mockCompleteJson.mockReset();
    const okRes = await generateExperienceAdvice({
      intent: {
        budgetCents: 1_500_000,
        useCases: ["游戏"],
        appearance: [],
        existingParts: [],
        constraints: [],
        region: "中国大陆",
      },
      proposal: {
        title: "测试",
        budgetCents: 1_500_000,
        items: [],
        compatibility: {
          status: "ok",
          message: "ok",
          blockCount: 0,
          warnCount: 0,
          unknownCount: 0,
          passCount: 0,
        },
      },
      candidates: [],
      config: fakeConfig,
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    suggestions: [
                      {
                        kind: "experience_advice",
                        category: "cpu",
                        title: "优先大三缓",
                        detail: "高帧率网游对缓存敏感",
                        productName: null,
                        requiresVerification: false,
                      },
                    ],
                  }),
                },
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    });
    expect(okRes.ok).toBe(true);

    const badRes = await generateExperienceAdvice({
      intent: {
        budgetCents: 1_500_000,
        useCases: ["游戏"],
        appearance: [],
        existingParts: [],
        constraints: [],
        region: "中国大陆",
      },
      proposal: {
        title: "测试",
        budgetCents: 1_500_000,
        items: [],
        compatibility: {
          status: "ok",
          message: "ok",
          blockCount: 0,
          warnCount: 0,
          unknownCount: 0,
          passCount: 0,
        },
      },
      candidates: [],
      config: fakeConfig,
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    suggestions: [
                      {
                        kind: "experience_advice",
                        category: "cpu",
                        title: "越权字段测试",
                        detail: "带价格应被拒绝",
                        price: 2999,
                        requiresVerification: false,
                      },
                    ],
                  }),
                },
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    });
    expect(badRes.ok).toBe(false);
  });
});

describe("按需求反推预算（不无脑追问预算）", () => {
  it("narrateGoal 在反推预算时透明说明原因，不反推时保持原文", () => {
    const plain = narrateGoal({
      budgetCents: 1_000_000,
      useCases: ["游戏"],
      appearance: [],
      existingParts: [],
      constraints: [],
    });
    expect(plain).toBe("明白：预算 10,000 元，用途是游戏。我现在开始搭配。");

    const inferred = narrateGoal(
      {
        budgetCents: 1_500_000,
        useCases: ["直播", "游戏"],
        appearance: [],
        existingParts: [],
        constraints: [],
      },
      { inferredBudgetReason: "直播稳 260 帧通常需要 X3D 处理器配中高端 N 卡" },
    );
    expect(inferred).toContain("没有限定预算");
    expect(inferred).toContain("15,000 元");
    expect(inferred).toContain("X3D 处理器");
  });

  it("createDesignRequest 在模型给出 recommendedBudgetYuan 时跳过追问并直接出方案", async () => {
    mockCompleteJson.mockImplementation((options: { system: string }) => {
      if (options.system.includes("目标解析器")) {
        return {
          ok: true,
          data: {
            budgetYuan: null,
            recommendedBudgetYuan: 15000,
            recommendedBudgetReason: "直播打三角洲稳定 260 帧建议配大三缓处理器和中高端 N 卡",
            useCases: ["直播", "游戏"],
            appearance: [],
            existingParts: [],
            constraints: ["《三角洲行动》直播稳定 260 帧"],
            region: "中国大陆",
          },
        };
      }
      return { ok: false, reason: "测试桩：非意图步骤回退规则" };
    });

    const result = await service.createDesignRequest({
      rawInput: "我想要直播打三角洲稳定 260 帧，你帮我配置一台",
    });
    expect(result.proposal).not.toBeNull();
    expect(result.request.status).toBe("ready_to_review");
    expect(result.request.intent.budgetCents).toBe(1_500_000);

    const payloads = payloadsOf(result.request.id);
    const messages = payloads
      .filter((e): e is Extract<RigEvent, { type: "message" }> => e.type === "message")
      .map((e) => e.text);
    expect(messages[0]).toContain("没有限定预算");
    expect(messages[0]).toContain("15,000 元");
    expect(payloads.some((e) => e.type === "question")).toBe(false);
  });
});
