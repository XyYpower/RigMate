import { describe, expect, it } from "vitest";
import {
  detectAbnormalSwing,
  isSaneCategoryPrice,
  priceFreshnessOf,
  trimmedMedianCents,
} from "@/domain/price/cleaning";
import { rankCandidates, type RankedCandidate, type VerifiedPriceFact } from "@/domain/catalog/ranking";
import { structuredIntentSchema } from "@/contracts/design";

describe("price cleaning domain helpers", () => {
  it("validates category sanity bounds accurately", () => {
    expect(isSaneCategoryPrice("cpu", 189900)).toBe(true);
    expect(isSaneCategoryPrice("cpu", 5000)).toBe(false); // ¥50 too low
    expect(isSaneCategoryPrice("cpu", 5000000)).toBe(false); // ¥50,000 too high
    expect(isSaneCategoryPrice("gpu", 499900)).toBe(true);
    expect(isSaneCategoryPrice("gpu", 20000)).toBe(false); // ¥200 too low
    expect(isSaneCategoryPrice("storage", 69900)).toBe(true);
    expect(isSaneCategoryPrice("cooler", 14900)).toBe(true);
    expect(isSaneCategoryPrice("case", -100)).toBe(false);
    expect(isSaneCategoryPrice("ram", 100.5)).toBe(false);
  });

  it("computes trimmed median cents with outlier rejection for >= 5 samples", () => {
    expect(trimmedMedianCents([])).toBeNull();
    expect(trimmedMedianCents([199900])).toBe(199900);
    expect(trimmedMedianCents([200000, 180000, 220000])).toBe(200000);
    expect(trimmedMedianCents([100000, 200000, 210000, 220000, 999900])).toBe(210000);
    expect(trimmedMedianCents([10000, 190000, 200000, 210000, 220000, 999900])).toBe(205000);
  });

  it("flags sudden swings above 40%", () => {
    expect(detectAbnormalSwing(220000, null)).toEqual({ flagged: false, changeRatio: null });
    expect(detectAbnormalSwing(220000, 200000).flagged).toBe(false); // +10%
    expect(detectAbnormalSwing(280000, 200000).flagged).toBe(false); // +40% exact boundary
    const jump = detectAbnormalSwing(290000, 200000); // +45%
    expect(jump.flagged).toBe(true);
    expect(jump.changeRatio).toBeCloseTo(0.45, 5);
  });

  it("classifies freshness into fresh (<=7d), aging (8-30d), and stale (>30d)", () => {
    const now = "2026-06-15T00:00:00.000Z";
    expect(priceFreshnessOf("2026-06-13T00:00:00.000Z", now).status).toBe("fresh");
    expect(priceFreshnessOf("2026-06-08T00:00:00.000Z", now).status).toBe("fresh");
    expect(priceFreshnessOf("2026-06-01T00:00:00.000Z", now).status).toBe("aging");
    expect(priceFreshnessOf("2026-05-01T00:00:00.000Z", now).status).toBe("stale");
    expect(priceFreshnessOf("not-a-date", now)).toEqual({ status: "stale", ageDays: Number.POSITIVE_INFINITY });
  });

  it("rewards fresh prices more than aging prices in rankCandidates", () => {
    const now = "2026-06-15T00:00:00.000Z";
    const intent = structuredIntentSchema.parse({
      rawPrompt: "游戏主机",
      region: "中国大陆",
      budgetCents: 1000000,
      useCases: ["游戏"],
      appearance: [],
      constraints: [],
      existingParts: [],
    });
    const base: RankedCandidate[] = [
      {
        id: "cpu-a",
        category: "cpu",
        name: "AMD Ryzen 7 9700X",
        aliases: [],
        spec: { socket: "AM5", tdpW: 65, tier: 7, perfScore: 70 },
        qualityStatus: "supported",
        manufacturer: "AMD",
      },
      {
        id: "cpu-b",
        category: "cpu",
        name: "AMD Ryzen 7 9700X Box",
        aliases: [],
        spec: { socket: "AM5", tdpW: 65, tier: 7, perfScore: 70 },
        qualityStatus: "supported",
        manufacturer: "AMD",
      },
    ];
    const prices = new Map<string, VerifiedPriceFact>([
      [
        "cpu-a",
        {
          canonicalProductId: "cpu-a",
          priceCents: 219900,
          evidenceIds: ["pe-1"],
          capturedAt: "2026-06-01T00:00:00.000Z", // 14d aging
        },
      ],
      [
        "cpu-b",
        {
          canonicalProductId: "cpu-b",
          priceCents: 219900,
          evidenceIds: ["pe-2"],
          capturedAt: "2026-06-13T00:00:00.000Z", // 2d fresh
        },
      ],
    ]);

    const ranked = rankCandidates(base, intent, prices, now);
    expect(ranked[0]?.canonicalId).toBe("cpu-b");
    expect(ranked[0]?.priceFreshness).toBe("fresh");
    expect(ranked[0]?.retrievalReasons).toContain("行情新鲜（7 天内）");
    expect(ranked[1]?.canonicalId).toBe("cpu-a");
    expect(ranked[1]?.priceFreshness).toBe("aging");
    expect(ranked[1]?.retrievalReasons.some((r) => r.includes("超过 7 天"))).toBe(true);
  });
});
