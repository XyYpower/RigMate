import { describe, expect, it } from "vitest";
import { cnBrandMarketScore } from "@/domain/catalog/brands";
import { buildCategoryCandidates, isReferenceOrFeGpu, rankCandidates, type RankedCandidate } from "@/domain/catalog/ranking";

const INTENT = {
  budgetCents: 1_500_000,
  useCases: ["游戏"],
  appearance: [],
  existingParts: [],
  constraints: [],
  region: "中国大陆",
};

describe("中国大陆主流品牌优先排序", () => {
  it("同档同性能 AM5 主板：御三家（华硕/技嘉/微星）排在华擎之前", () => {
    const mobos: RankedCandidate[] = [
      {
        id: "hw-mb-asrock-b850-steel-legend-wifi",
        category: "motherboard",
        name: "华擎 B850 Steel Legend WiFi 钢铁传奇",
        aliases: [],
        spec: { socket: "AM5", chipset: "B850", ramType: "DDR5", formFactor: "ATX", ramSlots: 4, m2Slots: 4, sataPorts: 4, pcieX16Slots: 1, tier: 7, perfScore: 82 },
        qualityStatus: "supported",
      },
      {
        id: "hw-mb-gb-b850-aorus-elite-wifi7",
        category: "motherboard",
        name: "技嘉 B850 AORUS ELITE WIFI7 小雕",
        aliases: [],
        spec: { socket: "AM5", chipset: "B850", ramType: "DDR5", formFactor: "ATX", ramSlots: 4, m2Slots: 3, sataPorts: 4, pcieX16Slots: 1, tier: 7, perfScore: 82 },
        qualityStatus: "supported",
      },
      {
        id: "hw-mb-asus-tuf-b850-plus-wifi",
        category: "motherboard",
        name: "华硕 TUF GAMING B850-PLUS WIFI 重炮手",
        aliases: [],
        spec: { socket: "AM5", chipset: "B850", ramType: "DDR5", formFactor: "ATX", ramSlots: 4, m2Slots: 3, sataPorts: 4, pcieX16Slots: 1, tier: 7, perfScore: 81 },
        qualityStatus: "supported",
      },
    ];
    const ranked = rankCandidates(mobos, INTENT);
    expect(ranked[0]!.canonicalId).toBe("hw-mb-gb-b850-aorus-elite-wifi7");
    expect(ranked[1]!.canonicalId).toBe("hw-mb-asus-tuf-b850-plus-wifi");
    expect(ranked[2]!.canonicalId).toBe("hw-mb-asrock-b850-steel-legend-wifi");
    expect(ranked[2]!.retrievalReasons.join("；")).toContain("海外/国内小众品牌");
  });

  it("用户明确点名华擎时仍排第 1（不阻断主动选择）", () => {
    const mobos: RankedCandidate[] = [
      {
        id: "hw-mb-asrock-b850-steel-legend-wifi",
        category: "motherboard",
        name: "华擎 B850 Steel Legend WiFi 钢铁传奇",
        aliases: ["钢铁传奇", "B850 Steel Legend"],
        spec: { socket: "AM5", chipset: "B850", ramType: "DDR5", formFactor: "ATX", ramSlots: 4, m2Slots: 4, sataPorts: 4, pcieX16Slots: 1, tier: 7, perfScore: 82 },
        qualityStatus: "supported",
      },
      {
        id: "hw-mb-asus-tuf-b850-plus-wifi",
        category: "motherboard",
        name: "华硕 TUF GAMING B850-PLUS WIFI 重炮手",
        aliases: ["重炮手"],
        spec: { socket: "AM5", chipset: "B850", ramType: "DDR5", formFactor: "ATX", ramSlots: 4, m2Slots: 3, sataPorts: 4, pcieX16Slots: 1, tier: 7, perfScore: 81 },
        qualityStatus: "supported",
      },
    ];
    const { candidates } = buildCategoryCandidates({
      entries: mobos,
      category: "motherboard",
      intent: INTENT,
      queries: ["华擎 B850 Steel Legend WiFi 钢铁传奇"],
    });
    expect(candidates[0]!.canonicalId).toBe("hw-mb-asrock-b850-steel-legend-wifi");
    expect(candidates[0]!.bucket).toBe("exact");
  });

  it("海外/国内小众品牌在显卡/机箱/固态均标为 overseas 靠后", () => {
    expect(cnBrandMarketScore("gpu", "PNY", "PNY RTX 5070").tier).toBe("overseas");
    expect(cnBrandMarketScore("gpu", "ASUS", "华硕 TUF RTX 5070").tier).toBe("cn_tier1");
    expect(cnBrandMarketScore("case", "HYTE", "HYTE Y70").tier).toBe("overseas");
    expect(cnBrandMarketScore("case", "Lian Li", "联力 O11").tier).toBe("cn_tier1");
    expect(cnBrandMarketScore("storage", "Sabrent", "Sabrent Rocket 4").tier).toBe("overseas");
    expect(cnBrandMarketScore("storage", "Samsung", "三星 990 PRO").tier).toBe("cn_tier1");
  });

  it("显卡默认池剔除 FE 公版与无品牌参考卡，推具体品牌非公卡并继承同芯片档位参考", () => {
    const gpus: RankedCandidate[] = [
      {
        id: "hw-gpu-nv-5080-fe",
        category: "gpu",
        name: "RTX 5080 FE 公版（16GB）",
        aliases: ["5080 FE"],
        spec: { gpuChip: "RTX 5080", lengthMm: 304, tdpWatts: 360, pcie8pin: 0, twelveVhpwr: 1, tier: 9, perfScore: 140 },
        qualityStatus: "supported",
      },
      {
        id: "hw-gpu-nv-5070",
        category: "gpu",
        name: "RTX 5070",
        aliases: [],
        spec: { gpuChip: "RTX 5070", lengthMm: 242, tdpWatts: 250, pcie8pin: 0, twelveVhpwr: 1, tier: 8, perfScore: 100 },
        qualityStatus: "supported",
      },
      {
        id: "bc-asus-5070",
        category: "gpu",
        name: "ASUS TUF Gaming GeForce RTX 5070 OC",
        aliases: [],
        manufacturer: "ASUS",
        spec: { gpuChip: "RTX 5070", lengthMm: 329, tdpWatts: 250, pcie8pin: 0, twelveVhpwr: 1 },
        qualityStatus: "supported",
      },
      {
        id: "bc-msi-5080",
        category: "gpu",
        name: "MSI GeForce RTX 5080 GAMING TRIO OC",
        aliases: [],
        manufacturer: "MSI",
        spec: { gpuChip: "RTX 5080", lengthMm: 338, tdpWatts: 360, pcie8pin: 0, twelveVhpwr: 1 },
        qualityStatus: "supported",
      },
    ];
    expect(isReferenceOrFeGpu(gpus[0]!)).toBe(true);
    expect(isReferenceOrFeGpu(gpus[1]!)).toBe(true);
    expect(isReferenceOrFeGpu(gpus[2]!)).toBe(false);
    expect(isReferenceOrFeGpu(gpus[3]!)).toBe(false);

    // 默认池只返回有具体品牌的非公卡，且 1.5 万游戏（目标 gpu 9 档）优选 RTX 5080 非公卡
    const { candidates } = buildCategoryCandidates({
      entries: gpus,
      category: "gpu",
      intent: INTENT,
    });
    expect(candidates.map((c) => c.canonicalId)).toEqual(["bc-msi-5080", "bc-asus-5070"]);
    expect(candidates[0]!.effectiveTier).toBe(9);
    expect(candidates[1]!.effectiveTier).toBe(8);

    // 全池只有参考规格卡时安全降级不空池
    const onlyRef = buildCategoryCandidates({
      entries: [gpus[0]!, gpus[1]!],
      category: "gpu",
      intent: INTENT,
    });
    expect(onlyRef.candidates.length).toBe(2);

    // 用户主动点名公版时仍可命中
    const namedFe = buildCategoryCandidates({
      entries: gpus,
      category: "gpu",
      intent: INTENT,
      queries: ["RTX 5080 FE"],
    });
    expect(namedFe.candidates[0]!.canonicalId).toBe("hw-gpu-nv-5080-fe");
    expect(namedFe.candidates[0]!.bucket).toBe("exact");
  });

  it("2 万直播+游戏默认候选池剔除 RTX 5090（tier 10），但用户主动点名仍可命中", () => {
    const intent20k = { ...INTENT, budgetCents: 2_000_000, useCases: ["直播", "游戏"] };
    const pool: RankedCandidate[] = [
      {
        id: "ref-5090",
        category: "gpu",
        name: "RTX 5090 FE",
        aliases: [],
        spec: { gpuChip: "RTX 5090", tier: 10, perfScore: 220 },
        qualityStatus: "supported",
      },
      {
        id: "bc-msi-5090",
        category: "gpu",
        name: "MSI GeForce RTX 5090 32G VENTUS 3X",
        aliases: ["RTX 5090"],
        manufacturer: "MSI",
        spec: { gpuChip: "RTX 5090", tier: 10, vramGb: 32 },
        qualityStatus: "supported",
      },
      {
        id: "bc-msi-5080",
        category: "gpu",
        name: "MSI GeForce RTX 5080 16G GAMING TRIO",
        aliases: [],
        manufacturer: "MSI",
        spec: { gpuChip: "RTX 5080", tier: 9, vramGb: 16 },
        qualityStatus: "supported",
      },
    ];
    const defaultPool = buildCategoryCandidates({ entries: pool, category: "gpu", intent: intent20k });
    expect(defaultPool.candidates.map((c) => c.canonicalId)).toEqual(["bc-msi-5080"]);

    const named5090 = buildCategoryCandidates({
      entries: pool,
      category: "gpu",
      intent: intent20k,
      queries: ["我要上 RTX 5090"],
    });
    expect(named5090.candidates[0]!.canonicalId).toBe("bc-msi-5090");
    expect(named5090.candidates[0]!.bucket).toBe("exact");
  });

  it("否定语境「你疯了给我上5090」绝不误判为点名，反而排除全部 RTX 5090；默认显卡池按单芯片上限 3 张且 diversity 读 effectiveTier", () => {
    const refEntries: RankedCandidate[] = [
      { id: "ref-5090", category: "gpu", name: "RTX 5090 FE", aliases: ["5090"], spec: { gpuChip: "RTX 5090", tier: 10, perfScore: 220 }, qualityStatus: "supported" },
      { id: "ref-5080", category: "gpu", name: "RTX 5080 FE", aliases: ["5080"], spec: { gpuChip: "RTX 5080", tier: 9, perfScore: 175 }, qualityStatus: "supported" },
      { id: "ref-5070ti", category: "gpu", name: "RTX 5070 Ti", aliases: [], spec: { gpuChip: "RTX 5070 Ti", tier: 8, perfScore: 145 }, qualityStatus: "supported" },
      { id: "ref-5070", category: "gpu", name: "RTX 5070", aliases: [], spec: { gpuChip: "RTX 5070", tier: 7, perfScore: 115 }, qualityStatus: "supported" },
    ];
    const aibs: RankedCandidate[] = [
      { id: "bc-5090-1", category: "gpu", name: "MSI GeForce RTX 5090 VENTUS 3X", aliases: ["5090"], manufacturer: "MSI", spec: { gpuChip: "RTX 5090" }, qualityStatus: "supported" },
      { id: "bc-5080-1", category: "gpu", name: "ASUS TUF RTX 5080 OC", aliases: [], manufacturer: "ASUS", spec: { gpuChip: "RTX 5080" }, qualityStatus: "supported" },
      { id: "bc-5080-2", category: "gpu", name: "MSI RTX 5080 GAMING TRIO", aliases: [], manufacturer: "MSI", spec: { gpuChip: "RTX 5080" }, qualityStatus: "supported" },
      { id: "bc-5080-3", category: "gpu", name: "Gigabyte RTX 5080 GAMING OC", aliases: [], manufacturer: "Gigabyte", spec: { gpuChip: "RTX 5080" }, qualityStatus: "supported" },
      { id: "bc-5080-4", category: "gpu", name: "MSI RTX 5080 VENTUS 3X", aliases: [], manufacturer: "MSI", spec: { gpuChip: "RTX 5080" }, qualityStatus: "supported" },
      { id: "bc-5070ti-1", category: "gpu", name: "ASUS TUF RTX 5070 Ti OC", aliases: [], manufacturer: "ASUS", spec: { gpuChip: "RTX 5070 Ti" }, qualityStatus: "supported" },
      { id: "bc-5070ti-2", category: "gpu", name: "MSI RTX 5070 Ti GAMING TRIO", aliases: [], manufacturer: "MSI", spec: { gpuChip: "RTX 5070 Ti" }, qualityStatus: "supported" },
      { id: "bc-5070ti-3", category: "gpu", name: "Gigabyte RTX 5070 Ti WINDFORCE", aliases: [], manufacturer: "Gigabyte", spec: { gpuChip: "RTX 5070 Ti" }, qualityStatus: "supported" },
      { id: "bc-5070-1", category: "gpu", name: "ASUS Dual RTX 5070 OC", aliases: [], manufacturer: "ASUS", spec: { gpuChip: "RTX 5070" }, qualityStatus: "supported" },
    ];
    const all = [...refEntries, ...aibs];

    // 即便无预算，说「你疯了给我上5090」也不能把 5090 当成 exact/alias 点名，且默认池排除 5090
    const negated = buildCategoryCandidates({
      entries: all,
      category: "gpu",
      intent: { ...INTENT, budgetCents: null },
      queries: ["你疯了给我上5090，5090一张显卡都好几万了"],
    });
    expect(negated.candidates.some((c) => c.bucket === "exact" || c.bucket === "alias")).toBe(false);
    expect(negated.candidates.some((c) => c.canonicalId.includes("5090"))).toBe(false);

    // 2 万默认池：单芯片 ≤3 张（同时有 5080 与 5070 Ti），且 diversity 读取 effectiveTier 补进 RTX 5070（tier 7）
    const diversified = buildCategoryCandidates({
      entries: all,
      category: "gpu",
      intent: { ...INTENT, budgetCents: 2_000_000, useCases: ["直播", "游戏"] },
    });
    const count5080 = diversified.candidates.filter((c) => c.spec["gpuChip"] === "RTX 5080").length;
    expect(count5080).toBeLessThanOrEqual(3);
    expect(diversified.candidates.some((c) => c.spec["gpuChip"] === "RTX 5070 Ti")).toBe(true);
    expect(diversified.candidates.some((c) => c.bucket === "diversity" && c.spec["gpuChip"] === "RTX 5070")).toBe(true);
  });
});
