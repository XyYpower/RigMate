import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { followupQuestionFor, hasExplicitNoAppearance, intentNeedsInput, parseDesignIntent } from "@/domain/design/intent";

const tempDir = mkdtempSync(join(tmpdir(), "rigmate-followup-"));
process.env.RIGMATE_DB_PATH = join(tempDir, "test.db");
delete process.env.RIGMATE_LLM_API_KEY;
delete process.env.RIGMATE_LLM_BASE_URL;
delete process.env.RIGMATE_LLM_MODEL;

const { seedCatalogFixtureIntoDb } = await import("@/infra/catalog-import/fixture");
seedCatalogFixtureIntoDb();

const { createDesignRequest, reviseDesign } = await import("@/application/design/service");
const { updateDesignRequestIntent } = await import("@/infra/db/repositories/design-repository");
const { closeDatabase } = await import("@/infra/db/client");

afterAll(() => {
  closeDatabase();
  rmSync(tempDir, { recursive: true, force: true });
});

describe("needs_input follow-up & productivity/AI local use cases", () => {
  it("recognizes 生产力 and AI 本地部署 without polluting AI 绘图", () => {
    const aiLocal = parseDesignIntent({
      rawInput: "1w预算，生产力，跑ai本地部署的",
      region: "中国大陆",
    });
    expect(aiLocal.budgetCents).toBe(1_000_000);
    expect(aiLocal.useCases).toContain("生产力");
    expect(aiLocal.useCases).toContain("AI 本地部署");
    expect(aiLocal.useCases).not.toContain("AI 绘图");

    const aiDraw = parseDesignIntent({
      rawInput: "8000预算，AI绘图",
      region: "中国大陆",
    });
    expect(aiDraw.useCases).toContain("AI 绘图");
    expect(aiDraw.useCases).not.toContain("AI 本地部署");
  });

  it("exits needs_input on follow-up while preserving Turn 1 constraints", async () => {
    const first = await createDesignRequest({
      rawInput: "帮我配置一套1w预算的主机外观没要求，之后用技嘉品牌的主板和显卡就行",
      region: "中国大陆",
    });
    expect(first.proposal).toBeNull();
    expect(first.request.status).toBe("needs_input");

    // 模拟 Turn 1 经 LLM 提取到的 constraints
    updateDesignRequestIntent(
      first.request.id,
      {
        ...first.request.intent,
        constraints: ["主板和显卡用技嘉品牌"],
      },
      "needs_input",
    );

    const second = await reviseDesign(first.request.id, {
      instruction: "生产力，跑ai本地部署的",
    });
    expect(second.request.status).toBe("ready_to_review");
    expect(second.request.intent.budgetCents).toBe(1_000_000);
    expect(second.request.intent.useCases).toContain("生产力");
    expect(second.request.intent.useCases).toContain("AI 本地部署");
    expect(second.request.intent.constraints).toContain("主板和显卡用技嘉品牌");
    expect(second.proposal).not.toBeNull();
    expect(second.proposal?.version).toBe(1);
  });

  it("captures 外观无要求 and never re-asks about appearance", () => {
    const intent = parseDesignIntent({
      rawInput: "帮我配置一套1w预算的主机外观没要求",
      region: "中国大陆",
    });
    expect(intent.constraints).toContain("外观无要求");
    expect(hasExplicitNoAppearance(intent)).toBe(true);
    expect(followupQuestionFor(intent)).not.toMatch(/外观|颜值/);

    const complete = parseDesignIntent({
      rawInput: "1w预算，生产力，外观没要求",
      region: "中国大陆",
    });
    expect(intentNeedsInput(complete)).toBe(false);
    expect(followupQuestionFor(complete)).toBe("目标清楚了，按实用优先直接开始搭配。");
  });

  it("breaks follow-up loop when budget is known and user pushes back without new useCase", async () => {
    const first = await createDesignRequest({
      rawInput: "帮我配置一套1w预算的主机外观没要求，之后用技嘉品牌的主板和显卡就行",
      region: "中国大陆",
    });
    expect(first.request.status).toBe("needs_input");

    const second = await reviseDesign(first.request.id, {
      instruction: "外观没有要求我不是说了吗",
    });
    expect(second.request.status).toBe("ready_to_review");
    expect(second.request.intent.budgetCents).toBe(1_000_000);
    expect(second.request.intent.useCases).toContain("综合实用");
    expect(second.proposal).not.toBeNull();
  });
});
