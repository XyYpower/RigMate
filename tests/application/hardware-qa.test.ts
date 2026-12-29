import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { RigEvent } from "@/contracts/agent-events";
import type { DesignProposal } from "@/contracts/design";
import type { LlmConfig } from "@/infra/llm/client";

// 隔离 DB + 关闭外部 LLM：验证三路路由（咨询 / 无关引导 / 配机）端到端行为，
// 以及 qa-llm 提示词渲染与严格 JSON 解析。
const tempDir = mkdtempSync(join(tmpdir(), "rigmate-hardware-qa-"));
process.env.RIGMATE_DB_PATH = join(tempDir, "hardware-qa.db");
delete process.env.RIGMATE_LLM_API_KEY;

const { seedCatalogFixtureIntoDb } = await import("@/infra/catalog-import/fixture");
seedCatalogFixtureIntoDb();

const {
  answerHardwareQuestionWithLlm,
  buildHardwareQaPrompt,
  OFF_TOPIC_REDIRECT_ANSWER,
} = await import("@/application/design/qa-llm");
const service = await import("@/application/design/service");
const { closeDatabase } = await import("@/infra/db/client");
const { listAgentEventLog } = await import("@/infra/db/repositories/agent-event-log-repository");

afterAll(() => {
  closeDatabase();
  rmSync(tempDir, { recursive: true, force: true });
});

function payloadsOf(requestId: string): RigEvent[] {
  return listAgentEventLog(requestId).map((envelope) => envelope.payload);
}

const sampleProposal: DesignProposal = {
  id: "00000000-0000-4000-8000-000000000001",
  requestId: "00000000-0000-4000-8000-000000000002",
  version: 1,
  status: "draft",
  title: "游戏 · 预算 2 万",
  summary: "测试方案",
  budgetCents: 2_000_000,
  estimatedLowCents: 1_500_000,
  estimatedHighCents: 1_600_000,
  fitNotes: [],
  tradeoffs: [],
  unknowns: [],
  items: [
    {
      category: "gpu",
      label: "RTX 5080 16G",
      displayName: "微星 GeForce RTX 5080 16G",
      spec: { vramGb: 16 },
      sourceLevel: "verified_catalog",
      qualityStatus: "verified",
      catalogId: "gpu-5080",
      rationale: "2K 高刷甜点上限",
      priceEstimateLowCents: null,
      priceEstimateHighCents: null,
      priceBasis: "unknown",
      confirmationRequired: true,
      evidenceSourceIds: [],
      fieldQuality: {},
    },
    {
      category: "cpu",
      label: "锐龙7 7800X3D",
      displayName: "锐龙7 7800X3D",
      spec: { socket: "AM5" },
      sourceLevel: "verified_catalog",
      qualityStatus: "verified",
      catalogId: "cpu-7800x3d",
      rationale: "网游帧率强",
      priceEstimateLowCents: 249_900,
      priceEstimateHighCents: 249_900,
      priceBasis: "evidence",
      confirmationRequired: false,
      evidenceSourceIds: ["ev-1"],
      fieldQuality: {},
    },
  ],
  compatibility: {
    status: "unknown",
    passCount: 14,
    blockCount: 0,
    warnCount: 0,
    unknownCount: 1,
    message: "14 项通过，1 项待核实",
  },
  experienceAdvice: [],
  referencePrices: [{ category: "gpu", priceCents: 899_900 }],
  acceptedBuildId: null,
  createdAt: "2026-12-29T00:00:00.000Z",
  updatedAt: "2026-12-29T00:00:00.000Z",
};

const fakeConfig: LlmConfig = {
  baseUrl: "https://mock.example/v1",
  apiKey: "sk-mock",
  model: "glm-5.3-flash",
  timeoutMs: 3000,
};

describe("qa-llm（提示词与严格输出解析）", () => {
  it("buildHardwareQaPrompt 注入模型名、方案价格状态、兼容未知项与锚点事实", () => {
    const prompt = buildHardwareQaPrompt({
      question: "你用的什么模型分析得？5080 价格准吗？",
      modelName: "glm-5.3-flash",
      proposal: sampleProposal,
      intent: {
        budgetCents: 2_000_000,
        useCases: ["游戏"],
        appearance: [],
        existingParts: [],
        constraints: [],
        region: "CN",
      },
      recentMessages: ["2w 预算打三角洲", "你用的什么模型分析得？"],
      deterministicDraft: "显卡是微星 GeForce RTX 5080 16G，价格待确认。",
    });
    expect(prompt).toContain("configuredModel：glm-5.3-flash");
    expect(prompt).toContain("微星 GeForce RTX 5080 16G");
    expect(prompt).toContain("AI估价 ~¥8999");
    expect(prompt).toContain("已审核参考价约 ¥2499（非实时成交价）");
    expect(prompt).toContain("待核实/资料不足 1");
    expect(prompt).toContain("本地规则已核实的锚点事实");
  });

  it("answerHardwareQuestionWithLlm 正常解析严格 JSON 并拒绝缺字段/越权输出", async () => {
    const okResult = await answerHardwareQuestionWithLlm({
      question: "5080 和 5070 Ti 差多少？",
      modelName: fakeConfig.model,
      proposal: null,
      intent: null,
      recentMessages: [],
      deterministicDraft: null,
      config: fakeConfig,
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    answer: "2K 高刷下两者差距约 15% 左右，看实价差值决定性价比。",
                    offTopic: false,
                    suggestedActions: ["告诉我预算帮你搭配"],
                  }),
                },
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    });
    expect(okResult.ok).toBe(true);
    if (okResult.ok) {
      expect(okResult.data.offTopic).toBe(false);
      expect(okResult.data.suggestedActions).toEqual(["告诉我预算帮你搭配"]);
    }

    const badResult = await answerHardwareQuestionWithLlm({
      question: "写首诗",
      modelName: fakeConfig.model,
      proposal: null,
      intent: null,
      recentMessages: [],
      deterministicDraft: null,
      config: fakeConfig,
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    answer: "偏题了",
                    offTopic: true,
                    illegalExtraField: 123,
                  }),
                },
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    });
    expect(badResult.ok).toBe(false);
  });
});

describe("design service 三路路由（离线/无 Key 安全回退）", () => {
  it("首轮无关话题直接礼貌引导，不生成方案且保持 needs_input", async () => {
    const result = await service.createDesignRequest({ rawInput: "帮我写首诗" });
    expect(result.proposal).toBeNull();
    expect(result.request.status).toBe("needs_input");
    const answers = payloadsOf(result.request.id).filter((e) => e.type === "answer");
    expect(answers).toHaveLength(1);
    expect(answers[0]?.type === "answer" && answers[0].summary).toBe(OFF_TOPIC_REDIRECT_ANSWER.summary);
  });

  it("生成前咨询轮 → 礼貌回答，紧接着给预算和用途可无缝生成方案", async () => {
    const turn1 = await service.createDesignRequest({ rawInput: "5080 和 5070 Ti 差多少？" });
    expect(turn1.proposal).toBeNull();
    expect(turn1.request.status).toBe("needs_input");
    expect(payloadsOf(turn1.request.id).some((e) => e.type === "answer")).toBe(true);

    const turn2 = await service.reviseDesign(turn1.request.id, { instruction: "今天天气怎么样" });
    expect(turn2.proposal).toBeNull();
    const turn2Answers = payloadsOf(turn1.request.id).filter((e) => e.type === "answer");
    expect(turn2Answers.length).toBeGreaterThanOrEqual(2);

    const turn3 = await service.reviseDesign(turn1.request.id, { instruction: "预算 1w 主要玩 2K 游戏" });
    expect(turn3.proposal).not.toBeNull();
    expect(turn3.proposal?.version).toBe(1);
  });

  it("方案就绪后问无关话题或模型自省问题，不推进版本号、不重新生成方案", async () => {
    const created = await service.createDesignRequest({ rawInput: "预算 1.5 万，打 2K 游戏" });
    expect(created.proposal).not.toBeNull();
    const v1Id = created.proposal!.id;

    const offTopic = await service.reviseDesign(created.request.id, { instruction: "今天天气怎么样" });
    expect(offTopic.proposal?.id).toBe(v1Id);
    expect(offTopic.proposal?.version).toBe(1);
    expect(offTopic.versions).toHaveLength(1);
    const answers = payloadsOf(created.request.id).filter((e) => e.type === "answer");
    expect(answers.some((e) => e.type === "answer" && e.summary === OFF_TOPIC_REDIRECT_ANSWER.summary)).toBe(true);

    const metaQuestion = await service.reviseDesign(created.request.id, { instruction: "你用的什么模型分析得" });
    expect(metaQuestion.proposal?.id).toBe(v1Id);
    expect(metaQuestion.proposal?.version).toBe(1);
    expect(metaQuestion.versions).toHaveLength(1);
  });
});
