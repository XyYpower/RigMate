import { describe, expect, it } from "vitest";
import { matchTier12Brand } from "@/domain/catalog/brands";
import { extractTier12BuildcoresEntry, safeExtractM2Slots } from "@/infra/catalog-import/tier12-expand";

describe("一二线品牌名录匹配", () => {
  it("识别中英文常见一二线品牌，并拒绝冷门杂牌", () => {
    expect(matchTier12Brand("ASUS", "ROG STRIX B850-F")).toEqual({ canonical: "ASUS", zh: "华硕" });
    expect(matchTier12Brand(null, "MSI GeForce RTX 5070 GAMING TRIO")).toEqual({ canonical: "MSI", zh: "微星" });
    expect(matchTier12Brand("Seasonic", "FOCUS GX-850")).toEqual({ canonical: "Seasonic", zh: "海韵" });
    expect(matchTier12Brand("NoNameTech", "Super Ultra 9999")).toBeNull();
  });
});

describe("主板 m2_slots 安全阀", () => {
  it("无连字符 M-key 槽正常计数，忽略 Key-E；连字符脏展开整块留空", () => {
    expect(
      safeExtractM2Slots([
        { size: "2280", key: "M", interface: "PCIe 5.0 x4" },
        { size: "2242/2260/2280", key: "M", interface: "PCIe 4.0 x4" },
        { size: "2230", key: "E", interface: "WiFi" },
      ]),
    ).toBe(2);

    expect(
      safeExtractM2Slots([
        { size: "2280", key: "M", interface: "PCIe 4.0 x4" },
        { size: "2242-2260", key: "M", interface: "PCIe 4.0 x4" },
      ]),
    ).toBeUndefined();
  });
});

describe("extractTier12BuildcoresEntry 消费级现代准入与字段充实", () => {
  it("放行现代一二线非公显卡并补齐 gpuChip/vramGb/color/tags", () => {
    const entry = extractTier12BuildcoresEntry("gpu", {
      opendb_id: "gpu-test-5070",
      chipset: "GeForce RTX 5070 Ti",
      memory: 16,
      tdp: 300,
      length: 304,
      color: ["WHITE"],
      cooling: "3 Fans",
      power_connectors: { pcie_8_pin: 0, pcie_12VHPWR: 0, pcie_12V_2x6: 1 },
      metadata: { name: "ASUS TUF Gaming GeForce RTX 5070 Ti White OC", manufacturer: "ASUS", part_numbers: ["TUF-RTX5070TI-O16G-WHITE"] },
    });
    expect(entry).not.toBeNull();
    expect(entry?.manufacturer).toBe("ASUS");
    expect(entry?.color).toBe("白色");
    expect(entry?.spec).toMatchObject({ gpuChip: "RTX 5070 Ti", vramGb: 16, lengthMm: 304, tdpWatts: 300, twelveVhpwr: 1 });
    expect(entry?.tags).toEqual(expect.arrayContaining(["白色", "16GB显存", "三风扇"]));
    // 裸品牌名不能进 aliases（防止"华硕 6090"误命中全系华硕显卡），仅保留 MPN 型号编码
    expect(entry?.aliases).toEqual(["TUF-RTX5070TI-O16G-WHITE"]);
    expect(entry?.aliases).not.toContain("华硕");
    expect(entry?.aliases).not.toContain("ASUS");
  });

  it("拦截老旧世代显卡（RTX 20 / GTX 10）、小容量内存/固态与 2000W 电源", () => {
    expect(
      extractTier12BuildcoresEntry("gpu", {
        opendb_id: "old-2080",
        chipset: "GeForce RTX 2080",
        memory: 8,
        tdp: 215,
        length: 267,
        power_connectors: { pcie_8_pin: 2 },
        metadata: { name: "MSI RTX 2080", manufacturer: "MSI" },
      }),
    ).toBeNull();

    expect(
      extractTier12BuildcoresEntry("ram", {
        opendb_id: "small-ram",
        ram_type: "DDR4",
        modules: { quantity: 1 },
        capacity: 8,
        metadata: { name: "Kingston 8GB DDR4", manufacturer: "Kingston" },
      }),
    ).toBeNull();

    expect(
      extractTier12BuildcoresEntry("storage", {
        opendb_id: "small-ssd",
        interface: "M.2 PCIe 3.0 x4",
        capacity: 256,
        metadata: { name: "Samsung 256GB NVMe", manufacturer: "Samsung" },
      }),
    ).toBeNull();

    expect(
      extractTier12BuildcoresEntry("psu", {
        opendb_id: "huge-psu",
        wattage: 2000,
        connectors: { pcie_6_plus_2_pin: 8, pcie_12vhpwr: 2 },
        metadata: { name: "Cooler Master M2000 2000W", manufacturer: "Cooler Master" },
      }),
    ).toBeNull();
  });

  it("放行 850W 金牌全模组 ATX3.1 电源与 32GB DDR5 RGB 内存", () => {
    const psu = extractTier12BuildcoresEntry("psu", {
      opendb_id: "psu-850",
      wattage: 850,
      efficiency_rating: "80+ Gold",
      modular: "Full",
      color: ["BLACK"],
      connectors: { pcie_6_plus_2_pin: 4, pcie_12vhpwr: 1 },
      metadata: { name: "MSI MAG A850GL ATX 3.1 850W", manufacturer: "MSI" },
    });
    expect(psu?.spec).toMatchObject({ ratedWatts: 850, rating: "80PLUS 金牌", modular: "全模组", atxVersion: "3.1" });
    expect(psu?.color).toBe("黑色");

    const ram = extractTier12BuildcoresEntry("ram", {
      opendb_id: "ram-32",
      ram_type: "DDR5",
      modules: { quantity: 2 },
      capacity: 32,
      speed: 6000,
      rgb: true,
      metadata: { name: "G.Skill Trident Z5 RGB 32GB DDR5-6000", manufacturer: "G.Skill" },
    });
    expect(ram?.spec).toMatchObject({ ddrType: "DDR5", sticks: 2, capacityGb: 32, speedMhz: 6000, rgb: true });
    expect(ram?.tags).toEqual(expect.arrayContaining(["32GB", "DDR5", "RGB"]));
  });
});
