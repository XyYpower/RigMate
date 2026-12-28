import { describe, expect, it } from "vitest";
import { selectPlaybookGuidance } from "@/domain/design/playbook";
import { renderCatalogSelectionPrompt, validateSelectionOutput } from "@/application/design/intent-llm";
import { selectMainstreamCatalog } from "@/domain/catalog/mainstream";
import type { CandidateSummary } from "@/domain/catalog/ranking";
import type { SourcedCatalogEntry } from "@/infra/db/repositories/catalog-repository";

function makeEntry(overrides: Partial<SourcedCatalogEntry> & { id: string; category: SourcedCatalogEntry["category"] }): SourcedCatalogEntry {
  return {
    name: overrides.id,
    aliases: [],
    spec: {},
    source: "hwagent",
    manufacturer: null,
    series: null,
    model: null,
    variant: null,
    mpn: null,
    color: null,
    tags: [],
    marketStatus: "active",
    refPriceCents: null,
    priceChannel: null,
    priceUpdatedAt: null,
    qualityStatus: "supported",
    sourceVersion: "2026-10-14",
    ...overrides,
  };
}

describe("场景装机决策卡（Context Engineering）", () => {
  it("按用途/外观/约束/已有硬件确定性选取，且不超过 5 条并含通用底线", () => {
    const cards = selectPlaybookGuidance({
      useCases: ["3A 游戏", "视频剪辑"],
      appearance: ["白色", "海景房"],
      constraints: ["静音"],
      existingParts: ["电源（已有）"],
    });
    expect(cards.length).toBeLessThanOrEqual(5);
    expect(cards.some((line) => line.includes("游戏场景"))).toBe(true);
    expect(cards.some((line) => line.includes("剪辑渲染"))).toBe(true);
    expect(cards.some((line) => line.includes("白色/海景房"))).toBe(true);
    expect(cards[cards.length - 1]).toContain("通用底线");
  });

  it("renderCatalogSelectionPrompt 注入决策卡、世代表摘要与品类预算（有价格时）", () => {
    const candidates: CandidateSummary[] = [
      {
        canonicalId: "gpu-5070",
        category: "gpu",
        name: "RTX 5070",
        spec: { gpuChip: "RTX 5070", tier: 8 },
        qualityStatus: "supported",
        sourceIds: [],
        missingFields: [],
        priceCents: 459_900,
        color: "白色",
        tags: ["白色"],
        generation: { id: "gpu-rtx-50", key: "rtx-50", label: "NVIDIA GeForce RTX 50", status: "current", score: 6, reason: "当前主流" },
        retrievalReasons: ["贴合预算"],
      },
    ];
    const prompt = renderCatalogSelectionPrompt({
      intent: { budgetCents: 1_200_000, useCases: ["游戏"], appearance: ["白色"], existingParts: [], constraints: [], region: "中国大陆" },
      candidates,
    });
    expect(prompt).toContain("scenarioGuidance");
    expect(prompt).toContain("generationSummary");
    expect(prompt).toContain("categoryBudgets");
    expect(prompt).toContain("白色");
    expect(prompt).toContain("NVIDIA GeForce RTX 50");
  });
});

describe("selection-v3 世代声明守卫接线", () => {
  it("prior 候选说“最新一代”会被改写，current 候选原样保留", () => {
    const priorCandidate: CandidateSummary = {
      canonicalId: "gpu-4070s",
      category: "gpu",
      name: "RTX 4070 SUPER",
      spec: { gpuChip: "RTX 4070 SUPER", tier: 7 },
      qualityStatus: "supported",
      sourceIds: [],
      missingFields: [],
      priceCents: null,
      generation: { id: "gpu-rtx-40", key: "rtx-40", label: "NVIDIA GeForce RTX 40", status: "prior", score: 0, reason: "世代：上一代" },
      retrievalReasons: ["必填完整"],
    };
    const currentCandidate: CandidateSummary = {
      canonicalId: "gpu-5070",
      category: "gpu",
      name: "RTX 5070",
      spec: { gpuChip: "RTX 5070", tier: 8 },
      qualityStatus: "supported",
      sourceIds: [],
      missingFields: [],
      priceCents: null,
      generation: { id: "gpu-rtx-50", key: "rtx-50", label: "NVIDIA GeForce RTX 50", status: "current", score: 6, reason: "世代：当前主流" },
      retrievalReasons: ["必填完整"],
    };

    const priorRes = validateSelectionOutput(
      [priorCandidate],
      [{ category: "gpu", catalogId: "gpu-4070s", reason: "这是最新一代旗舰显卡" }],
    );
    expect(priorRes.ok).toBe(true);
    if (priorRes.ok) {
      expect(priorRes.data.rationaleByCategory.gpu).not.toContain("最新一代");
      expect(priorRes.data.rationaleByCategory.gpu).toContain("按规则排序入选");
    }

    const currentRes = validateSelectionOutput(
      [currentCandidate],
      [{ category: "gpu", catalogId: "gpu-5070", reason: "最新一代甜点显卡，适合 2K 游戏" }],
    );
    expect(currentRes.ok).toBe(true);
    if (currentRes.ok) {
      expect(currentRes.data.rationaleByCategory.gpu).toBe("最新一代甜点显卡，适合 2K 游戏");
    }
  });
});

describe("主流精简目录筛选（selectMainstreamCatalog）", () => {
  it("剔除 legacy/out_of_scope 和 <2021 老型号，保留 verified 与现代主流", () => {
    const entries: SourcedCatalogEntry[] = [
      makeEntry({ id: "cpu-old-socket", category: "cpu", spec: { socket: "LGA1200", tier: 4 } }),
      makeEntry({ id: "cpu-old-year", category: "cpu", spec: { socket: "AM4", tier: 4 } }),
      makeEntry({ id: "cpu-modern", category: "cpu", spec: { socket: "AM5", tier: 8 } }),
      makeEntry({ id: "gpu-verified", category: "gpu", source: "manual", qualityStatus: "verified", spec: { gpuChip: "RTX 4080 SUPER" } }),
      makeEntry({ id: "gpu-legacy", category: "gpu", spec: { gpuChip: "RTX 2080 Ti", tier: 5 } }),
      makeEntry({ id: "gpu-archived", category: "gpu", marketStatus: "archived", spec: { gpuChip: "RTX 5070" } }),
    ];
    const years = new Map<string, number>([
      ["cpu-old-year", 2019],
      ["cpu-modern", 2024],
    ]);
    const selected = selectMainstreamCatalog(entries, years);
    const ids = selected.map((entry) => entry.id);
    expect(ids).toContain("cpu-modern");
    expect(ids).toContain("gpu-verified");
    expect(ids).not.toContain("cpu-old-socket");
    expect(ids).not.toContain("cpu-old-year");
    expect(ids).not.toContain("gpu-legacy");
    expect(ids).not.toContain("gpu-archived");
  });
});
