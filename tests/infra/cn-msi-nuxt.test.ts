import { describe, expect, it } from "vitest";
import { msiNuxtRows, parseMsiNuxtBoard } from "@/infra/catalog-import/cn/msi-nuxt";

// msi.cn 规格页解析：字段只从所属标签行取、带原文摘录、取不到就进 unparsed。
// 夹具按真实页面结构手工裁剪（cellTitle + cellContent 行、窄屏重复标题、尾部 Nuxt 载荷），
// 用例里的数值与写法都来自 2026-12-18 实抓的 msi.cn 页面。

const V = 'data-v-044fc933';

/** 一行规格：标题 + 值块（值块首部是只在窄屏显示的重复标题，解析器必须先剥掉它） */
function row(title: string, body: string): string {
  return `<div class="content__row" ${V}><div class="cellTitle" ${V}>${title}</div><div class="cellContent" ${V}><div class="cellContent__title" ${V}>${title}</div><div ${V}>${body}</div></div></div>`;
}

const page = (rows: string[], title = "MSI Official Site"): string =>
  [
    "<!DOCTYPE html><html><head>",
    // 样式表里也有 .cellTitle / .cellContent 选择器：不能被当成行
    `<style>.content__row[${V}]{display:flex}.cellTitle[${V}]{display:none}.cellContent[${V}]{flex:1 1 0}.cellContent__title[${V}]{font-size:16px}</style>`,
    `<title>${title}</title></head><body><main><section><div class="spec">`,
    ...rows,
    `</div></section></main><script type="application/json" id="__NUXT_DATA__">[["ShallowReactive",1],{"data":2},["Reactive",7],{"@context":8,"cellTitle":"not a row"}]</script></body></html>`,
  ].join("");

/** 2026 新页面：英文长行（MPG X870E CARBON WIFI） */
const NEW_LAYOUT = page([
  row("Product Name", "MPG X870E CARBON WIFI"),
  row("Chipset", "AMD X870E"),
  row("CPU", "Supports AMD Ryzen™ 9000/ 8000/ 7000 Series Desktop Processors<br>Socket AM5"),
  row(
    "Memory",
    "4x DDR5 UDIMM, Maximum Memory Capacity 256GB<br>Memory 支持 DDR5 9000 - 5600 (OC) MT/s / 5600 - 4800 (JEDEC) MT/s<br>• 2DPC 2R Max speed up to 5600+ MT/s",
  ),
  row(
    "Slot",
    "3x PCI-E x16 插槽（数量）<br>PCI_E1 Gen PCIe 5.0 supports up to x16 (From CPU)<br>PCI_E2 Gen PCIe 5.0 supports up to x4 (From CPU)<br>PCI_E3 Gen PCIe 4.0 supports up to x4 (From Chipset)<br>PCI_E1 slot<br>• Supports PCIe 5.0 x16 (For Ryzen™ 9000/ 7000 Series processors)",
  ),
  row(
    "Storage",
    "4x M.2 (Qty)<br>M.2_1 源 (From CPU) supports up to PCIe 5.0 x4, supports 22110/2280 devices<br>M.2_2 源 (From CPU) supports up to PCIe 5.0 x4, supports 2280 devices<br>M.2_3 源 (From Chipset) supports up to PCIe 4.0 x4, supports 22110/2280 devices<br>M.2_4 源 (From Chipset) supports up to PCIe 4.0 x4 / SATA mode, supports 2280 devices<br>8x SATA 6G (Qty)<br>M2_1 slot<br>• Supports up to PCIe 5.0 x4",
  ),
  row("PCB Info", "ATX<br>243.84mmx304.8mm<br>"),
]);

/** AM4 老型号：中文短行（PRO Z690-P DDR4 页面形态），没有 Product Name 行 */
const LEGACY_LAYOUT = page(
  [
    row("CPU (最高支持)", "i9"),
    row("CPU 插槽", "1700"),
    row("芯片组", "Intel ® Z690 Chipset"),
    row("DDR4 内存", "5000(OC)/ 4800(OC)/ 4266(OC)/ 3200(JEDEC)/ 2933(JEDEC) MHz"),
    row("内存插槽数", "4"),
    row("M.2 接口", "2"),
    row("PCI-E X1", "3"),
    row("PCI-E X16", "2"),
    row("SATAIII 接口", "4"),
    row("尺寸规格", "ATX"),
  ],
  "PRO Z690-P DDR4",
);

describe("msi.cn 规格行提取", () => {
  it("只取 cellTitle/cellContent 行，样式表与 Nuxt 载荷里的同名字符串不算", () => {
    const rows = msiNuxtRows(NEW_LAYOUT);
    expect(rows.map((item) => item.title)).toEqual(["Product Name", "Chipset", "CPU", "Memory", "Slot", "Storage", "PCB Info"]);
    // 值块首部的窄屏重复标题被剥掉，剩下的是规格原文
    expect(rows[2]!.text).toBe("Supports AMD Ryzen™ 9000/ 8000/ 7000 Series Desktop Processors\nSocket AM5");
  });

  it("值块里有嵌套 div 时按配对结束，不会吞到下一行", () => {
    const html = page([row("CPU", "Supports <div data-x>Intel® Core™ Ultra Processors</div> LGA 1851"), row("Chipset", "INTEL B860")]);
    const parsed = parseMsiNuxtBoard(html)!;
    expect(parsed.spec.socket).toBe("LGA1851");
    expect(parsed.spec.chipset).toBe("B860");
  });

  it("没有规格行的空壳页返回 null", () => {
    expect(parseMsiNuxtBoard("<!DOCTYPE html><html><head><title>x</title></head><body><div id=\"__nuxt\"></div></body></html>")).toBeNull();
  });
});

describe("msi.cn 主板决策字段", () => {
  it("英文长行：八个字段全部取到，且与页面写法一致", () => {
    const parsed = parseMsiNuxtBoard(NEW_LAYOUT)!;
    expect(parsed.productName).toBe("MPG X870E CARBON WIFI");
    expect(parsed.productNameSource).toBe("row");
    expect(parsed.spec).toEqual({
      chipset: "X870E",
      socket: "AM5",
      ramSlots: 4,
      ramType: "DDR5",
      pcieX16Slots: 3,
      m2Slots: 4,
      sataPorts: 8,
      formFactor: "ATX",
    });
    expect(parsed.unparsed).toEqual([]);
  });

  it("lanes 不是槽数：'supports up to PCIe 5.0 x4' / 'up to x16' 不会被当成数量", () => {
    const parsed = parseMsiNuxtBoard(NEW_LAYOUT)!;
    // Slot 行里 "PCI_E1 Gen PCIe 5.0 supports up to x16" 的 16、Storage 行里的 x4 都没被计入
    expect(parsed.spec.pcieX16Slots).toBe(3);
    expect(parsed.spec.m2Slots).toBe(4);
  });

  it("每个字段都带『标签: 原文』摘录，摘录里能看到支撑该值的写法", () => {
    const parsed = parseMsiNuxtBoard(NEW_LAYOUT)!;
    const excerptOf = (field: string) => parsed.evidence.find((item) => item.fieldPath === `spec.${field}`)!.excerpt;
    expect(excerptOf("socket")).toMatch(/^CPU: .*Socket AM5/);
    expect(excerptOf("chipset")).toMatch(/^Chipset: .*AMD X870E/);
    expect(excerptOf("ramSlots")).toMatch(/^Memory: .*4x DDR5 UDIMM/);
    expect(excerptOf("pcieX16Slots")).toMatch(/^Slot: 3x PCI-E x16/);
    expect(excerptOf("m2Slots")).toMatch(/^Storage: 4x M\.2 \(Qty\)/);
    expect(excerptOf("sataPorts")).toMatch(/^Storage: .*8x SATA 6G \(Qty\)/);
    expect(excerptOf("formFactor")).toMatch(/^PCB Info: ATX 243\.84mmx304\.8mm$/);
  });

  it("中文短行（AM4 / 600 系老型号）：插槽只写触点数、代次写在标签里、板型是整行值", () => {
    const parsed = parseMsiNuxtBoard(LEGACY_LAYOUT)!;
    expect(parsed.productName).toBe("PRO Z690-P DDR4");
    expect(parsed.productNameSource).toBe("title");
    expect(parsed.spec).toEqual({
      chipset: "Z690",
      socket: "LGA1700",
      ramType: "DDR4",
      ramSlots: 4,
      m2Slots: 2,
      sataPorts: 4,
      pcieX16Slots: 2,
      formFactor: "ATX",
    });
    expect(parsed.unparsed).toEqual([]);
  });

  it("中文短行的插槽不认识就不写（'CPU 插槽 => AM4' 认，未知触点数不猜）", () => {
    const am4 = parseMsiNuxtBoard(page([row("CPU 插槽", "AMD Socket AM4"), row("芯片组", "AMD ® B550 Chipset"), row("尺寸规格", "Micro ATX")], "B550M PRO-VDH WIFI"))!;
    expect(am4.spec.socket).toBe("AM4");
    expect(am4.spec.chipset).toBe("B550");
    expect(am4.spec.formFactor).toBe("mATX");
    const bareAm4 = parseMsiNuxtBoard(page([row("CPU 插槽", "AM4")], "B450M MORTAR MAX"))!;
    expect(bareAm4.spec.socket).toBe("AM4");
    const unknown = parseMsiNuxtBoard(page([row("CPU 插槽", "4794")], "x"))!;
    expect(unknown.spec.socket).toBeUndefined();
    expect(unknown.unparsed.map((item) => item.field)).toContain("socket");
  });

  it("内存条数不再要求 UDIMM 字样（X870I / Z790 EDGE 的 Memory 行写作 '2x DDR5, Maximum …'）", () => {
    const parsed = parseMsiNuxtBoard(page([row("Memory", "2x DDR5, Maximum Memory Capacity 128GB<br>Memory 支持 DDR5 10000 - 5600 (OC) MT/s")]))!;
    expect(parsed.spec.ramSlots).toBe(2);
    expect(parsed.spec.ramType).toBe("DDR5");
  });

  it("页面没有内存行时，代次只从官网型号名尾部取；没有就不写", () => {
    const fromName = parseMsiNuxtBoard(
      page([row("Memory Channel", "Dual"), row("内存插槽数", "2"), row("尺寸规格", "Mirco-ATX")], "PRO H610M-E DDR4"),
    )!;
    expect(fromName.spec.ramType).toBe("DDR4");
    expect(fromName.spec.ramSlots).toBe(2);
    // 微星官网把 Micro-ATX 拼成了 Mirco-ATX：这是页面原样，不是别的板型
    expect(fromName.spec.formFactor).toBe("mATX");
    const noName = parseMsiNuxtBoard(page([row("Memory Channel", "Dual")], "PRO H610M-E"))!;
    expect(noName.spec.ramType).toBeUndefined();
    expect(noName.unparsed.map((item) => item.field)).toContain("ramType");
  });

  it("M.2：页面写明板载数时以板载数为准（GODLIKE 的 8x 含扩展卡 2 个）", () => {
    const godlike = parseMsiNuxtBoard(
      page([
        row(
          "Storage",
          [
            "8x M.2 (Qty)",
            "M.2_1 源 (From CPU) supports up to PCIe 5.0 x4",
            "M.2_2 源 (From CPU) supports up to PCIe 4.0 x4",
            "M.2_3 源 (From Chipset) supports up to PCIe 4.0 x4",
            "M.2_4 源 (From Chipset) supports up to PCIe 4.0 x4",
            "M.2_5 源 (From Chipset) supports up to PCIe 4.0 x4 / SATA mode",
            "M.2_6 源 (From CPU+Chipset) supports up to PCIe 5.0 x4 + PCIe 4.0 x4",
            "M.2_1 Source (via M.2 XPANDER-Z SLIDER GEN5) supports up to PCIe 5.0 x4",
            "* Supports onboard 6x M.2 slots and additional 2x M.2 slots via M.2 card.",
          ].join("<br>"),
        ),
      ]),
    )!;
    expect(godlike.spec.m2Slots).toBe(6);
  });

  it("M.2：汇总数与逐槽明细对不上、页面又没写板载数 → 判歧义不取（X870I EDGE TI EVO：1x (Qty) 却列出 M.2_1…M.2_3）", () => {
    const disputed = parseMsiNuxtBoard(
      page([
        row(
          "Storage",
          "1x M.2 (Qty)<br>M.2_1 源 (From CPU) supports up to PCIe 5.0 x4<br>M.2_2 源 (From Chipset) supports up to PCIe 4.0 x4<br>M.2_3 源 (From Chipset) supports up to PCIe 4.0 x4<br>2x SATA 6G (Qty)<br>5-in-1 XPANDER Card<br>M.2_3 slot (From X870 chipset)",
        ),
      ]),
    )!;
    expect(disputed.spec.m2Slots).toBeUndefined();
    expect(disputed.unparsed.find((item) => item.field === "m2Slots")!.reason).toMatch(/对不上/);
    // 同一行的 SATA 汇总不受影响
    expect(disputed.spec.sataPorts).toBe(2);
  });

  it("同一行出现多个不同的汇总数 → 判歧义不取", () => {
    const parsed = parseMsiNuxtBoard(page([row("Storage", "4x SATA 6G (Qty)<br>6x SATA 6G (Qty)")]))!;
    expect(parsed.spec.sataPorts).toBeUndefined();
    expect(parsed.unparsed.map((item) => item.field)).toContain("sataPorts");
  });

  it("PCI-E：只有 x4 小槽的板子 x16 槽数是 1，不把 '1x PCI-E x4 slot' 算进去（B860M MORTAR）", () => {
    const parsed = parseMsiNuxtBoard(
      page([row("Slot", "1x PCI-E x16 插槽（数量）<br>1x PCI-E x4 slot<br>PCI_E1 Gen PCIe 5.0 supports up to x16 (From CPU)<br>PCI_E2 Gen PCIe 4.0 supports up to x4 (From Chipset)")]),
    )!;
    expect(parsed.spec.pcieX16Slots).toBe(1);
  });

  it("板型取 PCB Info 首段：mATX / Mini-ITX / E-ATX，三围不参与；不认识的写法不写", () => {
    const of = (pcb: string) => parseMsiNuxtBoard(page([row("PCB Info", pcb)]))!.spec.formFactor;
    expect(of("mATX<br>243.84mmx243.84mm")).toBe("mATX");
    expect(of("Mini-ITX<br>170mmx170mm")).toBe("ITX");
    expect(of("E-ATX<br>304.8mmx277mm")).toBe("E-ATX");
    expect(of("CEB<br>305mmx264mm")).toBeUndefined();
  });

  it("芯片组只认『厂牌 + 标准型号』；自由文本不写", () => {
    const of = (text: string) => parseMsiNuxtBoard(page([row("Chipset", text)]))!.spec.chipset;
    expect(of("INTEL B860")).toBe("B860");
    expect(of("Intel ® H610 Chipset")).toBe("H610");
    expect(of("Promontory 21")).toBeUndefined();
  });

  it("数量越界即丢弃（安全阀），字段留空并留原因", () => {
    const parsed = parseMsiNuxtBoard(page([row("Storage", "40x M.2 (Qty)")]))!;
    expect(parsed.spec.m2Slots).toBeUndefined();
    expect(parsed.unparsed.find((item) => item.field === "m2Slots")!.reason).toMatch(/越界/);
  });
});
