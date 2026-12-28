import { describe, expect, it } from "vitest";
import { allocateCategoryBudgets } from "@/domain/design/budget-allocation";
import { composeCoherentPicks } from "@/domain/design/compose";
import { generateDesignProposal } from "@/domain/design/proposal";
import { rankCandidates, type CandidateSummary, type RankedCandidate } from "@/domain/catalog/ranking";
import { reviseIntentWithRules } from "@/domain/design/revision";
import { runBuildChecks } from "@/domain/rules/engine";
import type { BuildItemCategory } from "@/domain/build/types";

function makeCandidate(
  id: string,
  category: BuildItemCategory,
  name: string,
  spec: Record<string, unknown>,
  priceCents: number | null,
  extra: Partial<CandidateSummary> = {},
): CandidateSummary {
  return {
    canonicalId: id,
    category,
    name,
    spec,
    qualityStatus: "supported",
    sourceIds: [],
    missingFields: [],
    priceCents,
    retrievalReasons: [],
    ...extra,
  };
}

describe("品类预算分配与已有件重分配", () => {
  it("无预算返回 null；游戏向给显卡更高占比", () => {
    expect(allocateCategoryBudgets({ budgetCents: null, useCases: ["游戏"] })).toBeNull();
    const gaming = allocateCategoryBudgets({ budgetCents: 1_000_000, useCases: ["游戏"] })!;
    const office = allocateCategoryBudgets({ budgetCents: 1_000_000, useCases: ["办公"] })!;
    expect(gaming.gpu!).toBeGreaterThan(office.gpu!);
    expect(office.cpu!).toBeGreaterThan(gaming.cpu!);
  });

  it("排除已有硬件后，剩余类别的目标预算总和仍等于整机预算", () => {
    const allocated = allocateCategoryBudgets({ budgetCents: 1_000_000, useCases: ["游戏"] }, ["gpu", "case"])!;
    expect(allocated.gpu).toBeUndefined();
    expect(allocated.case).toBeUndefined();
    const sum = Object.values(allocated).reduce((acc, value) => acc + (value ?? 0), 0);
    expect(Math.abs(sum - 1_000_000)).toBeLessThanOrEqual(5);
  });
});

describe("composeCoherentPicks 整机合价预算守卫", () => {
  it("带参考价时自动降级非固定件，把 8 件合价压进预算且不增阻断", () => {
    const byCategory = new Map<BuildItemCategory, CandidateSummary[]>([
      ["cpu", [
        makeCandidate("cpu-hi", "cpu", "CPU 高端", { socket: "AM5", tdpWatts: 120 }, 350_000),
        makeCandidate("cpu-mid", "cpu", "CPU 主流", { socket: "AM5", tdpWatts: 65 }, 160_000),
      ]],
      ["motherboard", [
        makeCandidate("mb-hi", "motherboard", "MB 高端", { socket: "AM5", ramType: "DDR5", formFactor: "ATX", ramSlots: 4, m2Slots: 3, sataPorts: 4, pcieX16Slots: 1 }, 200_000),
        makeCandidate("mb-mid", "motherboard", "MB 主流", { socket: "AM5", ramType: "DDR5", formFactor: "mATX", ramSlots: 4, m2Slots: 2, sataPorts: 4, pcieX16Slots: 1 }, 100_000),
      ]],
      ["gpu", [
        makeCandidate("gpu-hi", "gpu", "GPU 高端", { lengthMm: 320, tdpWatts: 250, pcie8pin: 0, twelveVhpwr: 1 }, 600_000),
        makeCandidate("gpu-mid", "gpu", "GPU 主流", { lengthMm: 280, tdpWatts: 180, pcie8pin: 1, twelveVhpwr: 0 }, 320_000),
      ]],
      ["ram", [makeCandidate("ram-1", "ram", "RAM 32G", { ddrType: "DDR5", sticks: 2 }, 70_000)]],
      ["storage", [makeCandidate("ssd-1", "storage", "SSD 1T", { interface: "m2_nvme" }, 50_000)]],
      ["psu", [makeCandidate("psu-1", "psu", "PSU 750W", { ratedWatts: 750, pcie8pin: 2, twelveVhpwr: 1 }, 60_000)]],
      ["cooler", [makeCandidate("cool-1", "cooler", "Cooler", { supportedSockets: ["AM5"], heightMm: 155 }, 20_000)]],
      ["case", [makeCandidate("case-1", "case", "Case", { supportedFormFactors: ["ATX", "mATX"], maxGpuLengthMm: 380, maxCoolerHeightMm: 170 }, 40_000)]],
    ]);

    const picks = composeCoherentPicks({
      byCategory,
      intent: { budgetCents: 850_000, useCases: ["游戏"], appearance: [], existingParts: [], constraints: [], region: "中国大陆" },
      check: runBuildChecks,
    });
    const total = [...Object.entries(picks)].reduce((sum, [cat, id]) => {
      const candidate = byCategory.get(cat as BuildItemCategory)!.find((item) => item.canonicalId === id)!;
      return sum + (candidate.priceCents ?? 0);
    }, 0);
    expect(total).toBeLessThanOrEqual(850_000);
  });
});

describe("结构化电商属性匹配与颜色确认", () => {
  it("白色与海景房命中结构化字段排在前面，且明确白色款不误触发人工确认", () => {
    const candidates: RankedCandidate[] = [
      {
        id: "case-plain",
        category: "case",
        name: "普通机箱 A",
        aliases: [],
        color: "黑色",
        tags: ["中塔"],
        spec: { supportedFormFactors: ["ATX"], maxGpuLengthMm: 380, maxCoolerHeightMm: 170, caseStyle: "中塔" },
        qualityStatus: "supported",
      },
      {
        id: "case-white-fishtank",
        category: "case",
        name: "乔思伯 X400",
        aliases: [],
        color: "白色",
        tags: ["白色", "海景房"],
        spec: { supportedFormFactors: ["ATX"], maxGpuLengthMm: 410, maxCoolerHeightMm: 175, caseStyle: "海景房" },
        qualityStatus: "supported",
      },
    ];
    const intent = { budgetCents: null, useCases: [], appearance: ["白色", "海景房"], existingParts: [], constraints: [], region: "中国大陆" };
    const ranked = rankCandidates(candidates, intent);
    expect(ranked[0]?.canonicalId).toBe("case-white-fishtank");

    const proposal = generateDesignProposal({ requestId: "00000000-0000-4000-8000-000000000001", intent, candidates: ranked });
    expect(proposal.status).toBe("ok");
    if (proposal.status !== "ok") return;
    expect(proposal.proposal.items[0]?.confirmationRequired).toBe(false);
  });
});

describe("无 LLM 规则式点名换件修订", () => {
  it("识别「显卡换成 RTX 4060」并写入 constraints", () => {
    const result = reviseIntentWithRules(
      { budgetCents: 1_000_000, useCases: ["游戏"], appearance: [], existingParts: [], constraints: [], region: "中国大陆" },
      "显卡换成 RTX 4060",
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.intent.constraints).toContain("指定显卡：RTX 4060");
  });
});
