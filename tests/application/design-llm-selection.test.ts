import { describe, expect, it } from "vitest";
import {
  budgetTierCap,
  createCompactSelectionIds,
  proposeSwapWithLlm,
  renderCatalogSelectionPrompt,
  selectCatalogCandidatesWithLlm,
  validateSelectionOutput,
} from "@/application/design/intent-llm";
import type { CandidateSummary } from "@/domain/catalog/ranking";

const config = {
  baseUrl: "https://gw.example.com/v1",
  apiKey: "sk-test",
  model: "test-model",
  timeoutMs: 1000,
};

const candidates: CandidateSummary[] = [
  {
    canonicalId: "cpu-9600x",
    category: "cpu",
    name: "AMD Ryzen 5 9600X",
    spec: { socket: "AM5", tdpWatts: 65 },
    qualityStatus: "supported",
    sourceIds: [],
    missingFields: [],
    priceCents: 239_900,
    retrievalReasons: ["必填字段 2/2 完整", "已审核价格 ¥2,399 在预算内"],
  },
  {
    canonicalId: "cpu-partial-x",
    category: "cpu",
    name: "演示 partial",
    spec: {},
    qualityStatus: "supported",
    sourceIds: [],
    missingFields: ["socket", "tdpWatts"],
    priceCents: null,
    retrievalReasons: ["必填字段缺 socket、tdpWatts"],
  },
  {
    canonicalId: "gpu-rtx4060",
    category: "gpu",
    name: "NVIDIA RTX 4060",
    spec: { tdpWatts: 115 },
    qualityStatus: "verified",
    sourceIds: ["src-1"],
    missingFields: [],
    priceCents: 239_900,
    retrievalReasons: ["必填字段 1/1 完整"],
  },
];

function llmFetchWith(content: string) {
  return async () => new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 });
}

describe("受约束的候选选择（内核恢复 Task D）", () => {
  it("只接受候选池中存在的 catalogId，并保留模型理由", async () => {
    const result = await selectCatalogCandidatesWithLlm({
      intent: { budgetCents: 800_000, useCases: ["游戏"], appearance: [], existingParts: [], constraints: [], region: "中国大陆" },
      candidates,
      config,
      fetchImpl: llmFetchWith('{"selections":[{"category":"cpu","catalogId":"cpu-9600x","reason":"预算内保留 AM5 平台"}]}'),
    });
    expect(result).toEqual({
      ok: true,
      data: { selectedIds: { cpu: "cpu-9600x" }, rationaleByCategory: { cpu: "预算内保留 AM5 平台" } },
    });
  });

  it("模型返回候选池之外的型号或类别不符时拒绝，不把它带入方案", async () => {
    const madeUp = await selectCatalogCandidatesWithLlm({
      intent: { budgetCents: 800_000, useCases: ["游戏"], appearance: [], existingParts: [], constraints: [], region: "中国大陆" },
      candidates,
      config,
      fetchImpl: llmFetchWith('{"selections":[{"category":"gpu","catalogId":"gpu-made-up","reason":"更强"}]}'),
    });
    expect(madeUp.ok).toBe(false);

    const mismatched = validateSelectionOutput(candidates, [
      { category: "gpu", catalogId: "cpu-9600x", reason: "类别错配" },
    ]);
    expect(mismatched.ok).toBe(false);
    expect(mismatched).toEqual({ ok: false, reason: "模型选择了候选列表之外的型号或不匹配的类别" });
  });

  it("越权字段（schema 之外的键）导致整体拒绝并回退规则式", async () => {
    const result = await selectCatalogCandidatesWithLlm({
      intent: { budgetCents: 800_000, useCases: ["游戏"], appearance: [], existingParts: [], constraints: [], region: "中国大陆" },
      candidates,
      config,
      fetchImpl: llmFetchWith(
        '{"selections":[{"category":"cpu","catalogId":"cpu-9600x","reason":"ok"}],"inventedSpec":{"socket":"X999"}}',
      ),
    });
    expect(result.ok).toBe(false);
  });

  it("重复类别只保留首个选择；未知类别被忽略", () => {
    const result = validateSelectionOutput(candidates, [
      { category: "cpu", catalogId: "cpu-9600x", reason: "首选" },
      { category: "cpu", catalogId: "cpu-partial-x", reason: "重复（忽略）" },
      { category: "watercooler", catalogId: "cpu-9600x", reason: "未知类别（忽略）" },
    ]);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.selectedIds).toEqual({ cpu: "cpu-9600x" });
    }
  });

  it("候选摘要只透出有限字段（含质量状态与缺失字段），不暴露数据库形态", () => {
    const prompt = renderCatalogSelectionPrompt({
      intent: { budgetCents: 800_000, useCases: [], appearance: [], existingParts: [], constraints: [], region: "中国大陆" },
      candidates,
    });
    expect(prompt).toContain("qualityStatus");
    expect(prompt).toContain("missingFields");
    expect(prompt).toContain("verifiedPriceCents");
    expect(prompt).not.toContain("sourceIds");
    expect(prompt).not.toContain("canonicalProductId");
  });
});

describe("预算档位守卫（selection-v2：提示词 + tierCap 兜底）", () => {
  // 1 万 + 游戏：目标档位 gpu 8 / cpu 6 / motherboard 5 / ram 6 / storage 6 / case 5，各放宽 1 档
  const intent = {
    budgetCents: 1_000_000,
    useCases: ["游戏"],
    appearance: [],
    existingParts: [],
    constraints: [],
    region: "中国大陆",
  };

  function gpu(id: string, tier: number, priceCents: number | null, bucket: CandidateSummary["bucket"]): CandidateSummary {
    return {
      canonicalId: id,
      category: "gpu",
      name: id,
      spec: { tier, tdpWatts: 200 },
      qualityStatus: "supported",
      sourceIds: [],
      missingFields: [],
      priceCents,
      retrievalReasons: [],
      bucket,
    };
  }

  it("提示词附带预算目标档位；没有预算时不带", () => {
    const prompt = renderCatalogSelectionPrompt({ intent, candidates: [gpu("gpu-x", 8, null, "ranked")] });
    expect(prompt).toContain("预算目标档位");
    expect(prompt).toContain('"gpu":8');
    expect(prompt).toContain('"cpu":6');
    const noBudget = renderCatalogSelectionPrompt({
      intent: { ...intent, budgetCents: null },
      candidates: [gpu("gpu-x", 8, null, "ranked")],
    });
    expect(noBudget).not.toContain("预算目标档位");
  });

  it("无已审核价格且高出目标档位 1 档以上的选择被忽略（类别交给规则）；有价格或用户点名的不受限", () => {
    const cap = budgetTierCap(intent);
    expect(cap).toEqual({ gpu: 9, cpu: 7, motherboard: 6, ram: 7, storage: 7, case: 6 });
    const pool = [
      gpu("gpu-tier10", 10, null, "ranked"),
      gpu("gpu-tier10-priced", 10, 8_000_00, "ranked"),
      gpu("gpu-tier10-named", 10, null, "exact"),
      gpu("gpu-tier9", 9, null, "ranked"),
    ];
    const overTier = validateSelectionOutput(pool, [{ category: "gpu", catalogId: "gpu-tier10", reason: "更强" }], cap);
    expect(overTier.ok && overTier.data.selectedIds).toEqual({});

    const atCap = validateSelectionOutput(pool, [{ category: "gpu", catalogId: "gpu-tier9", reason: "压线" }], cap);
    expect(atCap.ok && atCap.data.selectedIds).toEqual({ gpu: "gpu-tier9" });
    const priced = validateSelectionOutput(
      pool,
      [{ category: "gpu", catalogId: "gpu-tier10-priced", reason: "有价格按价格算" }],
      cap,
    );
    expect(priced.ok && priced.data.selectedIds).toEqual({ gpu: "gpu-tier10-priced" });
    const named = validateSelectionOutput(pool, [{ category: "gpu", catalogId: "gpu-tier10-named", reason: "点名" }], cap);
    expect(named.ok && named.data.selectedIds).toEqual({ gpu: "gpu-tier10-named" });
  });

  it("selectCatalogCandidatesWithLlm 接入守卫：模型硬选旗舰显卡时这条选择不生效", async () => {
    const pool = [gpu("gpu-tier10", 10, null, "ranked"), gpu("gpu-tier7", 7, null, "ranked")];
    const result = await selectCatalogCandidatesWithLlm({
      intent,
      candidates: pool,
      config,
      fetchImpl: llmFetchWith('{"selections":[{"category":"gpu","catalogId":"gpu-tier10","reason":"性能最强"}]}'),
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.data.selectedIds).toEqual({});
  });

  it("换件不能借机升档：无已审核价格的替换件高出被换件 1 档以上被拒绝，由规则兜底", async () => {
    const currentGpu = { category: "gpu" as const, label: "当前显卡", spec: { tier: 6 } };
    const pool = [gpu("gpu-tier9", 9, null, "ranked"), gpu("gpu-tier7", 7, null, "ranked")];
    const overTier = await proposeSwapWithLlm({
      findings: [{ ruleId: "R-X", status: "block", conclusion: "冲突", suggestedAction: "换件" }],
      currentItem: currentGpu,
      candidates: pool,
      config,
      fetchImpl: llmFetchWith('{"selections":[{"category":"gpu","catalogId":"gpu-tier9","reason":"解决冲突"}]}'),
    });
    expect(overTier).toEqual({ ok: false, reason: "换件提案的型号高出被换件的档位上限" });
    const withinCap = await proposeSwapWithLlm({
      findings: [{ ruleId: "R-X", status: "block", conclusion: "冲突", suggestedAction: "换件" }],
      currentItem: currentGpu,
      candidates: pool,
      config,
      fetchImpl: llmFetchWith('{"selections":[{"category":"gpu","catalogId":"gpu-tier7","reason":"解决冲突"}]}'),
    });
    expect(withinCap).toEqual({ ok: true, data: { category: "gpu", catalogId: "gpu-tier7", reason: "解决冲突" } });
  });
});

describe("长 UUID 短码双向映射（防轻量模型抄错 ID）", () => {
  it("超长 bc-<uuid> 在 Prompt 中压缩为短码，回传后确定性还原，伪造短码仍拒绝", async () => {
    const longId = "bc-1b972811-85ab-49e9-a554-01c68dbc32e9";
    const pool: CandidateSummary[] = [
      {
        canonicalId: longId,
        category: "gpu",
        name: "ASUS TUF RTX 5070",
        spec: { lengthMm: 305, tdpWatts: 250 },
        qualityStatus: "supported",
        sourceIds: [],
        missingFields: [],
        priceCents: null,
        retrievalReasons: [],
      },
    ];
    const idMap = createCompactSelectionIds(pool);
    expect(idMap.promptIdOf(longId)).toBe("p-gpu-1");
    expect(idMap.resolvePromptId("p-gpu-1")).toBe(longId);

    const prompt = renderCatalogSelectionPrompt({
      intent: { budgetCents: 1_000_000, useCases: ["游戏"], appearance: [], existingParts: [], constraints: [], region: "中国大陆" },
      candidates: pool,
      promptIdOf: idMap.promptIdOf,
    });
    expect(prompt).toContain('"catalogId":"p-gpu-1"');
    expect(prompt).not.toContain(longId);

    const ok = await selectCatalogCandidatesWithLlm({
      intent: { budgetCents: 1_000_000, useCases: ["游戏"], appearance: [], existingParts: [], constraints: [], region: "中国大陆" },
      candidates: pool,
      config,
      fetchImpl: llmFetchWith('{"selections":[{"category":"gpu","catalogId":"p-gpu-1","reason":"品牌非公卡"}]}'),
    });
    expect(ok).toEqual({
      ok: true,
      data: { selectedIds: { gpu: longId }, rationaleByCategory: { gpu: "品牌非公卡" } },
    });

    const forged = await selectCatalogCandidatesWithLlm({
      intent: { budgetCents: 1_000_000, useCases: ["游戏"], appearance: [], existingParts: [], constraints: [], region: "中国大陆" },
      candidates: pool,
      config,
      fetchImpl: llmFetchWith('{"selections":[{"category":"gpu","catalogId":"p-gpu-999","reason":"伪造"}]}'),
    });
    expect(forged.ok).toBe(false);
  });
});
