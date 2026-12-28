import { describe, expect, it } from "vitest";
import { cnBrandMarketScore } from "@/domain/catalog/brands";
import { buildCategoryCandidates, rankCandidates, type RankedCandidate } from "@/domain/catalog/ranking";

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
});
