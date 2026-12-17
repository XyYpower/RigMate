import { describe, expect, it } from "vitest";
import { buildCategoryCandidates, rankCandidates, type RankedCandidate } from "@/domain/catalog/ranking";
import { GENERATION_SCORE } from "@/domain/catalog/generations";
import type { StructuredIntent } from "@/contracts/design";

// 世代进入候选排序与默认池策略（世代表 generations.ts）：
// - 排序：current 加分、prior 中性、legacy/out_of_scope 重罚；
// - 默认池：legacy/out_of_scope 不占名额，用户点名不受影响，全是这类候选时才放开。

const INTENT: StructuredIntent = {
  budgetCents: null,
  useCases: [],
  appearance: [],
  existingParts: [],
  constraints: [],
  region: "中国大陆",
};

function entryOf(overrides: Partial<RankedCandidate> & { id: string; name: string }): RankedCandidate {
  return { category: "gpu", aliases: [], spec: {}, qualityStatus: "supported", ...overrides };
}

/** 必填字段齐全的显卡（长度/功耗/两种供电口），避免完整度差异干扰世代比较 */
const FULL_GPU_SPEC = { lengthMm: 300, tdpWatts: 250, pcie8pin: 0, twelveVhpwr: 1 };

describe("rankCandidates × 世代", () => {
  it("同完整度、同档位下：当前世代排在上一代前面，理由里带世代说明", () => {
    const ranked = rankCandidates(
      [
        entryOf({ id: "gpu-4070", name: "RTX 4070", spec: { ...FULL_GPU_SPEC, gpuChip: "RTX 4070", tier: 7 } }),
        entryOf({ id: "gpu-5070", name: "RTX 5070", spec: { ...FULL_GPU_SPEC, gpuChip: "RTX 5070", tier: 7 } }),
      ],
      INTENT,
    );
    expect(ranked.map((item) => item.canonicalId)).toEqual(["gpu-5070", "gpu-4070"]);
    expect(ranked[0]?.retrievalReasons).toContain("世代：NVIDIA GeForce RTX 50 当前在售主流");
    expect(ranked[0]?.generation?.status).toBe("current");
    expect(ranked[1]?.generation?.status).toBe("prior");
  });

  it("上一代不加不减分；停产平台重罚；没有世代字段时 generation 为 null、分数与上一代持平", () => {
    const base = rankCandidates([entryOf({ id: "gpu-4060", name: "RTX 4060", spec: { ...FULL_GPU_SPEC, gpuChip: "RTX 4060" } })], INTENT)[0];
    const unknown = rankCandidates([entryOf({ id: "gpu-x", name: "某显卡", spec: { ...FULL_GPU_SPEC } })], INTENT)[0];
    const legacy = rankCandidates([entryOf({ id: "gpu-3060", name: "RTX 3060", spec: { ...FULL_GPU_SPEC, gpuChip: "RTX 3060" } })], INTENT)[0];
    expect(base?.generation?.score).toBe(GENERATION_SCORE.prior);
    expect(unknown?.generation).toBeNull();
    expect(unknown?.retrievalReasons.join("|")).not.toContain("世代：");
    expect(legacy?.generation?.score).toBe(GENERATION_SCORE.legacy);
    // 完整度一项之差（约 10 分）抵不过停产惩罚：缺字段的当前世代仍排在完整的停产卡前面
    const mixed = rankCandidates(
      [
        entryOf({ id: "gpu-3060", name: "RTX 3060", spec: { ...FULL_GPU_SPEC, gpuChip: "RTX 3060", perfScore: 100 } }),
        entryOf({ id: "gpu-5060", name: "RTX 5060", spec: { lengthMm: 300, tdpWatts: 145, twelveVhpwr: 0, gpuChip: "RTX 5060" } }),
      ],
      INTENT,
    );
    expect(mixed.map((item) => item.canonicalId)).toEqual(["gpu-5060", "gpu-3060"]);
  });

  it("主板按芯片组：B850 排在 B650 前面；写错的 Z860 不解析、不加分", () => {
    const spec = (chipset: string) => ({ socket: "AM5", chipset, ramType: "DDR5", formFactor: "mATX", ramSlots: 4, m2Slots: 3, sataPorts: 4, pcieX16Slots: 1 });
    const ranked = rankCandidates(
      [
        entryOf({ id: "mb-650", name: "B650M 甲", category: "motherboard", spec: spec("B650") }),
        entryOf({ id: "mb-850", name: "B850M 乙", category: "motherboard", spec: spec("B850") }),
        entryOf({ id: "mb-860", name: "Z860 丙", category: "motherboard", spec: spec("Z860") }),
      ],
      INTENT,
    );
    expect(ranked[0]?.canonicalId).toBe("mb-850");
    expect(ranked.find((item) => item.canonicalId === "mb-860")?.generation).toBeNull();
  });
});

describe("buildCategoryCandidates × 默认池策略", () => {
  const current = entryOf({ id: "gpu-5070", name: "RTX 5070", spec: { ...FULL_GPU_SPEC, gpuChip: "RTX 5070", tier: 7 } });
  const prior = entryOf({ id: "gpu-4070", name: "RTX 4070", spec: { ...FULL_GPU_SPEC, gpuChip: "RTX 4070", tier: 7 } });
  const legacy = entryOf({ id: "gpu-3090", name: "RTX 3090", spec: { ...FULL_GPU_SPEC, gpuChip: "RTX 3090", tier: 9, perfScore: 100 } });
  const server = entryOf({ id: "gpu-l40s", name: "L40S", spec: { ...FULL_GPU_SPEC, gpuChip: "L40S", tier: 10, perfScore: 100 } });

  it("有可选的当前/上一代时：停产平台与服务器卡不进默认池（即使性能分更高），账目如实", () => {
    const { candidates, stats } = buildCategoryCandidates({ entries: [legacy, server, current, prior], category: "gpu", intent: INTENT, queries: [] });
    expect(candidates.map((item) => item.canonicalId)).toEqual(["gpu-5070", "gpu-4070"]);
    expect(stats.excludedByGeneration).toBe(2);
    expect(stats.considered).toBe(4);
    expect(stats.pooled).toBe(2);
  });

  it("用户点名的停产型号仍进 exact 桶", () => {
    // 纯数字不成型号短语（normalize.modelPhrases 要求字母+数字），点名要带字母
    const { candidates, stats } = buildCategoryCandidates({ entries: [legacy, current, prior], category: "gpu", intent: INTENT, queries: ["就用 RTX 3090"] });
    expect(candidates[0]?.canonicalId).toBe("gpu-3090");
    expect(candidates[0]?.bucket).toBe("exact");
    expect(stats.excludedByGeneration).toBe(0);
  });

  it("全是停产/范围外的类别不被清空（唯一候选不能被召回层滤掉）", () => {
    const { candidates, stats } = buildCategoryCandidates({ entries: [legacy, server], category: "gpu", intent: INTENT, queries: [] });
    expect(candidates).toHaveLength(2);
    expect(stats.excludedByGeneration).toBe(0);
    expect(candidates.every((item) => item.generation?.score === GENERATION_SCORE.legacy)).toBe(true);
  });

  it("没有世代字段的旧数据行为不变：照常入池", () => {
    const plain = entryOf({ id: "gpu-plain", name: "某显卡", spec: { ...FULL_GPU_SPEC, tier: 7 } });
    const { candidates, stats } = buildCategoryCandidates({ entries: [plain, current], category: "gpu", intent: INTENT, queries: [] });
    expect(candidates.map((item) => item.canonicalId)).toEqual(["gpu-5070", "gpu-plain"]);
    expect(stats.excludedByGeneration).toBe(0);
  });
});
