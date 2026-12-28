import { describe, expect, it } from "vitest";
import {
  aggregateMatchedQuotes,
  matchZolQuoteToCatalog,
  parseZolMerchantPricePage,
  parseZolQuotePage,
  summarizeZolMerchantPrices,
  zolPricePageUrl,
  type CatalogMatchEntry,
  type ZolRawQuote,
} from "@/infra/price-sync/zol-quotes";

describe("ZOL quote parser", () => {
  it("parses exact single-SKU prices, strips span blurbs, and rejects ranges/unavailable", () => {
    const html = `
      <ul>
        <li data-follow-id="p1001">
          <h3><a href="/ssd/index1001.shtml">致态 TiPlus7100 2TB <span>PCIe 4.0 高速固态</span></a></h3>
          <span class="price price-normal"><b class="price-sign">￥</b><b class="price-type">899</b></span>
        </li>
        <li data-follow-id="p1002">
          <h3><a href="/ssd/index1002.shtml">三星 990 PRO NVMe M.2 <span>旗舰系列</span></a></h3>
          <span class="price">参考价：￥<b class="price-type">359-1799</b></span>
        </li>
        <li data-follow-id="p1003">
          <h3><a href="/ssd/index1003.shtml">西数 SN850X 1TB <span>新品</span></a></h3>
          <span class="price"><b class="price-type">599</b>-1299</span>
        </li>
        <li data-follow-id="p1004">
          <h3><a href="/ssd/index1004.shtml">某型号固态 1TB</a></h3>
          <span class="price">暂无报价</span>
        </li>
        <li data-follow-id="p1005">
          <h3><a href="/ssd/index1005.shtml">某概念产品 1TB</a></h3>
          <span class="price"><b class="price-type">999</b></span>
        </li>
        <li data-follow-id="p1006">
          <h3><a href="/ssd/index1006.shtml">超便宜异常盘 1TB</a></h3>
          <span class="price"><b class="price-type">19</b></span>
        </li>
      </ul>
    `;

    const quotes = parseZolQuotePage(html, "storage");
    expect(quotes).toEqual([
      {
        zolProductId: "p1001",
        category: "storage",
        rawName: "致态 TiPlus7100 2TB",
        priceCents: 89900,
        evidenceUrl: "https://detail.zol.com.cn/ssd/index1001.shtml",
      },
    ]);
  });
});

describe("ZOL strict SKU matcher", () => {
  const catalog: CatalogMatchEntry[] = [
    {
      id: "gpu-asus-5070ti",
      category: "gpu",
      name: "ASUS TUF Gaming GeForce RTX 5070 Ti 16GB",
      manufacturer: "ASUS",
      spec: { gpuChip: "GeForce RTX 5070 Ti", vramGb: 16 },
    },
    {
      id: "gpu-asus-5070",
      category: "gpu",
      name: "ASUS TUF Gaming GeForce RTX 5070 12GB",
      manufacturer: "ASUS",
      spec: { gpuChip: "GeForce RTX 5070", vramGb: 12 },
    },
    {
      id: "gpu-gb-5070ti",
      category: "gpu",
      name: "Gigabyte Windforce GeForce RTX 5070 Ti 16GB",
      manufacturer: "Gigabyte",
      spec: { gpuChip: "GeForce RTX 5070 Ti", vramGb: 16 },
    },
    {
      id: "cpu-14600k",
      category: "cpu",
      name: "Intel Core i5-14600K",
      manufacturer: "Intel",
      spec: { socket: "LGA1700" },
    },
    {
      id: "cpu-14600kf",
      category: "cpu",
      name: "Intel Core i5-14600KF",
      manufacturer: "Intel",
      spec: { socket: "LGA1700" },
    },
    {
      id: "cpu-9700x",
      category: "cpu",
      name: "AMD Ryzen 7 9700X",
      manufacturer: "AMD",
      spec: { socket: "AM5" },
    },
    {
      id: "mb-b850m",
      category: "motherboard",
      name: "ASUS TUF Gaming B850M-PLUS WiFi",
      manufacturer: "ASUS",
      spec: { chipset: "B850", ramType: "DDR5" },
    },
    {
      id: "mb-b850",
      category: "motherboard",
      name: "ASUS TUF Gaming B850-PLUS WiFi",
      manufacturer: "ASUS",
      spec: { chipset: "B850", ramType: "DDR5" },
    },
    {
      id: "ram-d5-32-6000",
      category: "ram",
      name: "Kingston FURY Beast 32GB (2x16GB) DDR5-6000",
      manufacturer: "Kingston",
      spec: { ddrType: "DDR5", capacityGb: 32, sticks: 2, speedMhz: 6000 },
    },
    {
      id: "ssd-tiplus-1t",
      category: "storage",
      name: "Zhitai TiPlus7100 1TB NVMe",
      manufacturer: "Zhitai",
      spec: { capacityGb: 1000 },
    },
    {
      id: "psu-gx-850",
      category: "psu",
      name: "Seasonic FOCUS GX-850 850W",
      manufacturer: "Seasonic",
      spec: { ratedWatts: 850, rating: "80+ Gold" },
    },
    {
      id: "cooler-lt720-360",
      category: "cooler",
      name: "DeepCool LT720 360mm AIO",
      manufacturer: "DeepCool",
      spec: { coolerType: "aio", radiatorMm: 360 },
    },
  ];

  const makeQuote = (category: ZolRawQuote["category"], rawName: string, priceYuan: number): ZolRawQuote => ({
    zolProductId: "p999",
    category,
    rawName,
    priceCents: priceYuan * 100,
    evidenceUrl: "https://detail.zol.com.cn/test/index999.shtml",
  });

  it("matches exact GPU brand + chip + series via CN alias and blocks wrong chip/brand", () => {
    const ok = matchZolQuoteToCatalog(makeQuote("gpu", "华硕 TUF 重炮手 RTX 5070 Ti 16G", 6899), catalog);
    expect(ok?.entry.id).toBe("gpu-asus-5070ti");

    const wrongChip = matchZolQuoteToCatalog(makeQuote("gpu", "华硕 TUF 重炮手 RTX 5070 12G", 4899), catalog);
    expect(wrongChip?.entry.id).toBe("gpu-asus-5070");

    const noBrandMatch = matchZolQuoteToCatalog(makeQuote("gpu", "微星 魔龙 RTX 5070 Ti 16G", 7299), catalog);
    expect(noBrandMatch).toBeNull();
  });

  it("blocks variant mismatches across CPU, MB, RAM, SSD, PSU, cooler, and bundles", () => {
    expect(matchZolQuoteToCatalog(makeQuote("cpu", "Intel 酷睿 i5-14600KF", 1499), catalog)?.entry.id).toBe("cpu-14600kf");
    expect(matchZolQuoteToCatalog(makeQuote("cpu", "AMD Ryzen 7 9800X3D", 3599), catalog)).toBeNull();
    expect(matchZolQuoteToCatalog(makeQuote("cpu", "AMD Ryzen 7 9700X 主板套装", 3199), catalog)).toBeNull();

    expect(matchZolQuoteToCatalog(makeQuote("motherboard", "华硕 TUF GAMING B850M-PLUS WIFI 重炮手", 1399), catalog)?.entry.id).toBe("mb-b850m");
    expect(matchZolQuoteToCatalog(makeQuote("motherboard", "华硕 TUF GAMING B850-PLUS WIFI", 1599), catalog)?.entry.id).toBe("mb-b850");

    expect(matchZolQuoteToCatalog(makeQuote("ram", "金士顿 FURY Beast 超级野兽 DDR4 6000 32GB(16GBx2)", 599), catalog)).toBeNull();
    expect(matchZolQuoteToCatalog(makeQuote("ram", "金士顿 FURY Beast 超级野兽 DDR5 6000 32GB(16GBx2)", 799), catalog)?.entry.id).toBe("ram-d5-32-6000");

    expect(matchZolQuoteToCatalog(makeQuote("storage", "致态 TiPlus7100 2TB", 899), catalog)).toBeNull();
    expect(matchZolQuoteToCatalog(makeQuote("storage", "致态 TiPlus7100 1TB", 499), catalog)?.entry.id).toBe("ssd-tiplus-1t");

    expect(matchZolQuoteToCatalog(makeQuote("psu", "海韵 FOCUS GX-750 750W", 699), catalog)).toBeNull();
    expect(matchZolQuoteToCatalog(makeQuote("psu", "海韵 FOCUS GX-850 850W", 899), catalog)?.entry.id).toBe("psu-gx-850");

    expect(matchZolQuoteToCatalog(makeQuote("cooler", "九州风神 冰堡垒 LT720 240 水冷", 599), catalog)).toBeNull();
    expect(matchZolQuoteToCatalog(makeQuote("cooler", "九州风神 冰堡垒 LT720 360 水冷", 699), catalog)?.entry.id).toBe("cooler-lt720-360");

    // Regression: SKU part number CM4X32GC must not be misparsed as 4x32GB=128GB
    const ram128Catalog: CatalogMatchEntry[] = [
      {
        id: "ram-lp-128",
        category: "ram",
        name: "Corsair Vengeance LPX DDR4-3200 128GB (4x32GB)",
        manufacturer: "Corsair",
        spec: { ddrType: "DDR4", capacityGb: 128, sticks: 4, speedMhz: 3200 },
      },
    ];
    expect(
      matchZolQuoteToCatalog(makeQuote("ram", "海盗船复仇者LPX 32GB DDR4 3200（CM4X32GC3200C16K2E-CN）", 499), ram128Catalog),
    ).toBeNull();
  });

  it("builds ZOL price.shtml URLs and extracts ONLY dealer price-href quotes", () => {
    expect(zolPricePageUrl("p2113342")).toBe("https://detail.zol.com.cn/2114/2113342/price.shtml");
    expect(zolPricePageUrl("p2113342", 2)).toBe("https://detail.zol.com.cn/2114/2113342/price_2.shtml");
    expect(zolPricePageUrl("invalid")).toBeNull();

    const dealerHtml = `
      <div class="goods-card__price">参考报价：￥3799</div>
      <div class="price jd">￥3299</div>
      <div class="merchant__price">
        <a class="price-href buy-btn">￥3419 [带票]</a>
      </div>
      <div class="merchant__price">
        <a class="price-href buy-btn">&yen;3199 [现货]</a>
      </div>
      <div class="hot-list"><span class="price">￥999</span></div>
      <div class="merchant__price">
        <a class="price-href buy-btn">￥15</a>
      </div>
    `;
    expect(parseZolMerchantPricePage(dealerHtml, "cpu")).toEqual([341900, 319900]);
  });

  it("aggregates duplicate SKU matches into one trimmed median quote", () => {
    const q1 = matchZolQuoteToCatalog(makeQuote("storage", "致态 TiPlus7100 1TB", 489), catalog)!;
    const q2 = matchZolQuoteToCatalog(makeQuote("storage", "致态 TiPlus7100 1TB", 499), catalog)!;
    const q3 = matchZolQuoteToCatalog(makeQuote("storage", "致态 TiPlus7100 1TB", 519), catalog)!;
    const agg = aggregateMatchedQuotes([q1, q2, q3]);
    expect(agg).toHaveLength(1);
    expect(agg[0]?.canonicalProductId).toBe("ssd-tiplus-1t");
    expect(agg[0]?.medianPriceCents).toBe(49900);
    expect(agg[0]?.sampleCount).toBe(3);
  });

  it("flags 2-dealer bait spreads and trims outliers when >=3 dealer quotes exist", () => {
    const url = "https://detail.zol.com.cn/2114/2113342/price.shtml";
    const bait2 = summarizeZolMerchantPrices([117500, 233900], url)!;
    expect(bait2.highSpread).toBe(true);
    expect(bait2.spreadRatio).toBeCloseTo(233900 / 117500, 2);

    const normal2 = summarizeZolMerchantPrices([192400, 195900], url)!;
    expect(normal2.highSpread).toBe(false);

    const outlier3 = summarizeZolMerchantPrices([50000, 230000, 240000], url)!;
    expect(outlier3.medianPriceCents).toBe(235000);
    expect(outlier3.sampleCount).toBe(2);
    expect(outlier3.highSpread).toBe(false);
  });
});
