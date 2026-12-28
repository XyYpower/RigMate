import { describe, expect, it } from "vitest";
import { crossCompareMarketQuotes } from "@/domain/price/cross-compare";

describe("crossCompareMarketQuotes", () => {
  it("returns null on empty or invalid quotes", () => {
    expect(crossCompareMarketQuotes([])).toBeNull();
    expect(crossCompareMarketQuotes([{ source: "a", priceCents: -100, sampleCount: 1 }])).toBeNull();
  });

  it("classifies single valid quote as single_source", () => {
    const res = crossCompareMarketQuotes([{ source: "天极网", priceCents: 149900, sampleCount: 2 }]);
    expect(res).toEqual({
      status: "single_source",
      priceCents: 149900,
      minPriceCents: 149900,
      maxPriceCents: 149900,
      spreadRatio: null,
      sources: ["天极网"],
    });
  });

  it("marks close quotes (<=35% spread) as consensus with median fusion", () => {
    const res = crossCompareMarketQuotes([
      { source: "ZOL商家报价", priceCents: 390900, sampleCount: 6 },
      { source: "天极网", priceCents: 429900, sampleCount: 1 },
    ]);
    expect(res?.status).toBe("consensus");
    expect(res?.priceCents).toBe(410400);
    expect(res?.spreadRatio).toBeCloseTo((429900 - 390900) / 390900, 4);
  });

  it("flags widely diverging quotes (>35% spread) as divergent", () => {
    const res = crossCompareMarketQuotes([
      { source: "ZOL商家报价", priceCents: 138900, sampleCount: 2 },
      { source: "天极网", priceCents: 249900, sampleCount: 1 },
    ]);
    expect(res?.status).toBe("divergent");
    expect(res?.minPriceCents).toBe(138900);
    expect(res?.maxPriceCents).toBe(249900);
  });
});
