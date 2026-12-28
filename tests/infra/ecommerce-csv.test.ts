import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  ECOMMERCE_CSV_HEADERS,
  entriesToEcommerceCsv,
  parseEcommerceCsv,
} from "@/infra/catalog-import/ecommerce-csv";
import {
  archiveCatalogBySource,
  loadActiveCatalogEntries,
  resetCatalogDbCacheForTests,
  upsertCatalogEntries,
  type SourcedCatalogEntry,
} from "@/infra/db/repositories/catalog-repository";
import { closeDatabase, ensureDatabase } from "@/infra/db/client";
import { mapHwagentRecord } from "@/infra/catalog-import/hwagent/map";

const tempDir = mkdtempSync(join(tmpdir(), "rigmate-ecom-"));
const dbPath = join(tempDir, "test.db");

afterAll(() => {
  closeDatabase();
  resetCatalogDbCacheForTests();
  delete process.env.RIGMATE_DB_PATH;
  rmSync(tempDir, { recursive: true, force: true });
});

describe("电商风精选 CSV 往返与校验", () => {
  const sampleEntries: SourcedCatalogEntry[] = [
    {
      id: "cur-gpu-5070-white",
      category: "gpu",
      name: "七彩虹 RTX 5070 Ultra W 白色",
      nameZh: "七彩虹 RTX 5070 Ultra W 白色",
      aliases: ["5070 Ultra W", "白5070"],
      manufacturer: "七彩虹",
      series: null,
      model: null,
      variant: null,
      mpn: null,
      color: "白色",
      tags: ["白色", "12GB显存", "三风扇"],
      marketStatus: "active",
      refPriceCents: 459_900,
      priceChannel: "京东自营",
      priceUpdatedAt: "2026-12-28",
      refUrl: "https://item.jd.com/100000000001.html",
      spec: { gpuChip: "RTX 5070", lengthMm: 305, tdpWatts: 250, vramGb: 12, twelveVhpwr: 1, pcie8pin: 0, tier: 8 },
      source: "curated",
      qualityStatus: "supported",
      sourceVersion: "2026-12-28",
    },
  ];

  it("导出带 UTF-8 BOM 并能无损解析回条目", () => {
    const csv = entriesToEcommerceCsv(sampleEntries);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain(ECOMMERCE_CSV_HEADERS.join(","));

    const parsed = parseEcommerceCsv(csv);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.rows).toHaveLength(1);
    expect(parsed.rows[0]).toMatchObject({
      id: "cur-gpu-5070-white",
      category: "gpu",
      manufacturer: "七彩虹",
      color: "白色",
      tags: ["白色", "12GB显存", "三风扇"],
      refPriceCents: 459_900,
      priceChannel: "京东自营",
      priceUpdatedAt: "2026-12-28",
      marketStatus: "active",
      spec: {
        gpuChip: "RTX 5070",
        lengthMm: 305,
        tdpWatts: 250,
        vramGb: 12,
        twelveVhpwr: 1,
        pcie8pin: 0,
        tier: 8,
      },
    });
  });

  it("坏价格或未知类别整包拒绝并指出精确行号", () => {
    const badCsv = [
      ECOMMERCE_CSV_HEADERS.join(","),
      "bad-1,火星配件,某牌,测试品,,,,abc,,,在售",
    ].join("\n");
    const parsed = parseEcommerceCsv(badCsv);
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.errors[0]?.rowNumber).toBe(2);
    expect(parsed.errors[0]?.messages.join("；")).toContain("类别无法识别");
    expect(parsed.errors[0]?.messages.join("；")).toContain("参考价(元)需要正数");
  });

  it("hwagent 映射提取已有真实电商字段（容量/频率/冷排/电源认证/机箱形态）", () => {
    const ram = mapHwagentRecord(
      { id: "ram-t1", name_cn: "金士顿 FURY DDR5 6000 32GB", ddr: "DDR5", capacity_gb: 32, sticks: 2, speed_mt: 6000, rgb: true },
      "ram-t1",
      "ram",
    );
    expect(ram.spec).toMatchObject({ ddrType: "DDR5", sticks: 2, capacityGb: 32, speedMhz: 6000, rgb: true });
    expect(ram.tags).toEqual(expect.arrayContaining(["32GB", "RGB"]));

    const cooler = mapHwagentRecord(
      { id: "cool-t1", name_cn: "瓦尔基里 C360 白色 水冷", type: "aio", radiator_mm: 360, rgb: true, sockets: ["AM5", "LGA1700"] },
      "cool-t1",
      "cooler",
    );
    expect(cooler.color).toBe("白色");
    expect(cooler.spec).toMatchObject({ coolerType: "aio", radiatorMm: 360, rgb: true });
    expect(cooler.tags).toEqual(expect.arrayContaining(["白色", "360水冷", "RGB"]));

    const kase = mapHwagentRecord(
      { id: "case-t1", name_cn: "乔思伯 D300 黑色 海景房", type_cn: "中塔", formfactors: ["Micro-ATX"], gpu_max_len: 430, cooler_max_height: 180 },
      "case-t1",
      "case",
    );
    expect(kase.color).toBe("黑色");
    expect(kase.spec).toMatchObject({ caseStyle: "海景房" });
    expect(kase.tags).toEqual(expect.arrayContaining(["黑色", "海景房"]));
  });

  it("loadActiveCatalogEntries 跳过 archived 与 partial 冷数据", () => {
    closeDatabase();
    resetCatalogDbCacheForTests();
    process.env.RIGMATE_DB_PATH = dbPath;
    ensureDatabase();

    upsertCatalogEntries([
      {
        id: "bc-partial-1",
        category: "gpu",
        name: "BuildCores Old GPU",
        aliases: [],
        spec: { tdpWatts: 200 },
        source: "buildcores",
        qualityStatus: "partial",
      },
      {
        id: "hw-active-1",
        category: "gpu",
        name: "Active RTX 5070",
        aliases: [],
        spec: { lengthMm: 300, tdpWatts: 250, pcie8pin: 0, twelveVhpwr: 1 },
        source: "hwagent",
        qualityStatus: "supported",
        color: "白色",
        tags: ["白色"],
      },
    ]);

    const archivedCount = archiveCatalogBySource("buildcores");
    expect(archivedCount).toBe(1);
    const active = loadActiveCatalogEntries();
    expect(active.map((entry) => entry.id)).toEqual(["hw-active-1"]);
    expect(active[0]?.color).toBe("白色");
    expect(active[0]?.tags).toEqual(["白色"]);
  });
});
