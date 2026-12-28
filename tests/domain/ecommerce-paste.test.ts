import { describe, expect, it } from "vitest";
import {
  aggregateEcommercePaste,
  extractEcommerceListings,
} from "@/domain/price/ecommerce-paste";
import { matchZolQuoteToCatalog } from "@/infra/price-sync/zol-quotes";

describe("ecommerce search-page paste cleaner", () => {
  it("parses JD multi-line paste, PDD/Taobao format, and rejects bundles & accessories", () => {
    const raw = `
      ￥2659.00
      AMD 锐龙7 9800X3D 盒装台式机CPU处理器
      10万+条评价
      AMD京东自营旗舰店
      自营
      ￥2699.00
      AMD Ryzen 7 9800X3D 国行盒装
      满2000减100
      ￥2749.00
      AMD 锐龙7 9800X3D 全新盒装
      ￥4299.00
      AMD 锐龙7 9800X3D + 华硕 B850M 主板套装
      ￥19.00
      AMD 9800X3D CPU保护盖 扣具支架
    `;

    const extracted = extractEcommerceListings(raw, "cpu");
    expect(extracted.listings).toHaveLength(3);
    expect(extracted.rejectedCount).toBe(2);
    expect(extracted.listings.map((l) => l.priceCents)).toEqual([265900, 269900, 274900]);
  });

  it("aggregates target SKU mode and rejects conflicting CPU/GPU variants", () => {
    const catalog = [
      {
        id: "hw-amd-9800x3d",
        category: "cpu" as const,
        name: "AMD Ryzen 7 9800X3D",
        nameZh: "锐龙7 9800X3D",
        manufacturer: "AMD",
        spec: { socket: "AM5" },
      },
    ];
    const raw = `
      AMD 锐龙7 9800X3D 盒装 ¥2649
      AMD 锐龙7 9800X3D 盒装 ¥2699
      AMD 锐龙7 9800X3D 国行 ¥2799
      AMD 锐龙7 7800X3D 盒装 ¥2199
    `;

    const res = aggregateEcommercePaste({
      rawText: raw,
      category: "cpu",
      catalogEntries: catalog,
      targetCanonicalId: "hw-amd-9800x3d",
    });

    expect(res.matches).toHaveLength(1);
    expect(res.matches[0]?.sampleCount).toBe(3);
    expect(res.matches[0]?.medianPriceCents).toBe(269900);
    expect(res.rejectedCount).toBe(1);
  });

  it("auto-matches multi-SKU search pages with strict variant guard", () => {
    const catalog = [
      {
        id: "gpu-asus-5070",
        category: "gpu" as const,
        name: "ASUS TUF Gaming GeForce RTX 5070 12GB",
        manufacturer: "ASUS",
        spec: { gpuChip: "GeForce RTX 5070", vramGb: 12 },
      },
      {
        id: "gpu-asus-5070ti",
        category: "gpu" as const,
        name: "ASUS TUF Gaming GeForce RTX 5070 Ti 16GB",
        manufacturer: "ASUS",
        spec: { gpuChip: "GeForce RTX 5070 Ti", vramGb: 16 },
      },
    ];
    const raw = `
      华硕 TUF 重炮手 RTX 5070 12G 显卡 ¥4499
      华硕 TUF 重炮手 RTX 5070 12G 显卡 ¥4599
      华硕 TUF 重炮手 RTX 5070 Ti 16G 显卡 ¥6599
    `;

    const res = aggregateEcommercePaste({
      rawText: raw,
      category: "gpu",
      catalogEntries: catalog,
      matcher: (listing, entries) =>
        matchZolQuoteToCatalog(
          {
            zolProductId: "paste",
            category: "gpu",
            rawName: listing.title,
            priceCents: listing.priceCents,
            evidenceUrl: "https://item.jd.com/",
          },
          entries,
        )?.entry ?? null,
    });

    expect(res.matches).toHaveLength(2);
    const byId = new Map(res.matches.map((m) => [m.canonicalProductId, m.medianPriceCents]));
    expect(byId.get("gpu-asus-5070")).toBe(454900);
    expect(byId.get("gpu-asus-5070ti")).toBe(659900);
  });
});
