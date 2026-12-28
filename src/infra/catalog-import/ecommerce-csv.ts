import { specSchemaByCategory, type SpecRecord } from "@/domain/build/specs";
import { buildItemCategorySchema, type BuildItemCategory } from "@/domain/build/types";
import type { SourcedCatalogEntry, CatalogMarketStatus } from "@/infra/db/repositories/catalog-repository";
import { normalizeFormFactorLoose, normalizeSocketValue, parseCsv } from "./manual-csv";

/**
 * 电商风精选目录 CSV（Excel 友好，UTF-8 BOM）。
 *
 * 一张表覆盖：电商商品壳（名称/品牌/颜色/标签/链接/上下架）+ 参考行情（元/渠道/日期）
 * + 最小兼容规则内核字段 + 电商筛选字段。
 *
 * 纪律：
 * - 空单元格一律留空不填（不猜默认值）；
 * - 任何一行格式或 schema 非法，整包拒绝并逐行报错；
 * - 写入 price_evidence 仅当行明确填了参考价（元），并保留来源类型 curated_market。
 */

export const ECOMMERCE_CSV_HEADERS = [
  "SKU编号",
  "类别",
  "品牌",
  "商品名称",
  "别名",
  "颜色",
  "卖点标签",
  "参考价(元)",
  "价格渠道",
  "报价日期",
  "上架状态",
  "商品链接",
  "插槽",
  "芯片组",
  "显卡芯片",
  "板型",
  "内存代际",
  "内存条数",
  "内存容量GB",
  "内存频率MHz",
  "内存插槽数",
  "SSD接口",
  "SSD容量GB",
  "PCIe代际",
  "M.2槽数",
  "SATA口数",
  "PCIe x16槽数",
  "显卡长度mm",
  "显存GB",
  "TDP功耗W",
  "峰值功耗W",
  "额定功率W",
  "12VHPWR口数",
  "PCIe8pin口数",
  "电源认证",
  "模组类型",
  "散热类型",
  "支持插槽",
  "散热高度mm",
  "冷排mm",
  "机箱风格",
  "显卡限长mm",
  "散热限高mm",
  "档位",
  "性能分",
] as const;

type HeaderName = (typeof ECOMMERCE_CSV_HEADERS)[number];

const CATEGORY_TO_ZH: Record<BuildItemCategory, string> = {
  cpu: "CPU",
  motherboard: "主板",
  gpu: "显卡",
  ram: "内存",
  storage: "固态",
  psu: "电源",
  cooler: "散热器",
  case: "机箱",
};

const ZH_TO_CATEGORY: Record<string, BuildItemCategory> = {
  cpu: "cpu",
  处理器: "cpu",
  motherboard: "motherboard",
  主板: "motherboard",
  gpu: "gpu",
  显卡: "gpu",
  ram: "ram",
  内存: "ram",
  ssd: "storage",
  storage: "storage",
  固态: "storage",
  硬盘: "storage",
  存储: "storage",
  psu: "psu",
  电源: "psu",
  cooler: "cooler",
  散热器: "cooler",
  散热: "cooler",
  case: "case",
  机箱: "case",
};

const MARKET_STATUS_TO_ZH: Record<CatalogMarketStatus, string> = {
  active: "在售",
  archived: "下架",
  draft: "草稿",
};

function parseMarketStatusLabel(raw: string | undefined): CatalogMarketStatus | undefined {
  if (!raw) return "active";
  const value = raw.trim().toLowerCase();
  if (value === "active" || value === "在售") return "active";
  if (value === "archived" || value === "停产" || value === "下架") return "archived";
  if (value === "draft" || value === "草稿") return "draft";
  return undefined;
}

function csvEscape(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return "";
  const text = String(value);
  if (/[",\r\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

function splitSemi(raw: string | undefined): string[] {
  if (!raw) return [];
  return [...new Set(raw.split(/[;；]/).map((part) => part.trim()).filter(Boolean))];
}

function parseOptionalInt(
  raw: string | undefined,
  label: string,
  errors: string[],
  opts?: { positive?: boolean },
): number | undefined {
  const text = raw?.trim();
  if (!text) return undefined;
  const num = Number(text);
  if (!Number.isInteger(num) || (opts?.positive ? num <= 0 : num < 0)) {
    errors.push(`${label}需要${opts?.positive ? "正整数" : "非负整数"}（填了"${text}"）`);
    return undefined;
  }
  return num;
}

function parsePriceYuanToCents(raw: string | undefined, errors: string[]): number | null {
  const text = raw?.trim().replace(/^[¥￥]/, "").replace(/,/g, "");
  if (!text) return null;
  const num = Number(text);
  if (!Number.isFinite(num) || num <= 0) {
    errors.push(`参考价(元)需要正数（填了"${raw}"）`);
    return null;
  }
  return Math.round(num * 100);
}

/** 把活跃精选条目导出为带 UTF-8 BOM 的中文电商 CSV */
export function entriesToEcommerceCsv(entries: readonly SourcedCatalogEntry[]): string {
  const lines: string[] = [ECOMMERCE_CSV_HEADERS.join(",")];
  for (const entry of entries) {
    const spec = entry.spec as SpecRecord;
    const formFactor =
      entry.category === "motherboard"
        ? spec.formFactor ?? ""
        : (spec.supportedFormFactors ?? []).join(";");
    const ddr = entry.category === "motherboard" ? spec.ramType ?? "" : spec.ddrType ?? "";
    const ssdIface =
      spec.interface === "m2_nvme" ? "NVMe" : spec.interface === "sata" ? "SATA" : "";
    const coolerType =
      spec.coolerType === "air" ? "风冷" : spec.coolerType === "aio" ? "水冷" : "";
    const priceYuan =
      entry.refPriceCents !== null && entry.refPriceCents !== undefined
        ? String(Number((entry.refPriceCents / 100).toFixed(2)))
        : "";
    const row: Record<HeaderName, string | number | null | undefined> = {
      SKU编号: entry.id,
      类别: CATEGORY_TO_ZH[entry.category],
      品牌: entry.manufacturer ?? "",
      商品名称: entry.nameZh ?? entry.name,
      别名: entry.aliases.join(";"),
      颜色: entry.color ?? "",
      卖点标签: entry.tags.join(";"),
      "参考价(元)": priceYuan,
      价格渠道: entry.priceChannel ?? "",
      报价日期: entry.priceUpdatedAt ?? "",
      上架状态: MARKET_STATUS_TO_ZH[entry.marketStatus],
      商品链接: entry.refUrl ?? "",
      插槽: spec.socket ?? "",
      芯片组: spec.chipset ?? "",
      显卡芯片: spec.gpuChip ?? "",
      板型: formFactor,
      内存代际: ddr,
      内存条数: spec.sticks ?? "",
      内存容量GB: spec.capacityGb ?? "",
      内存频率MHz: spec.speedMhz ?? "",
      内存插槽数: spec.ramSlots ?? "",
      SSD接口: ssdIface,
      SSD容量GB: entry.category === "storage" ? spec.capacityGb ?? "" : "",
      PCIe代际: spec.pcieGen ?? "",
      "M.2槽数": spec.m2Slots ?? "",
      SATA口数: spec.sataPorts ?? "",
      "PCIe x16槽数": spec.pcieX16Slots ?? "",
      显卡长度mm: spec.lengthMm ?? "",
      显存GB: spec.vramGb ?? "",
      TDP功耗W: spec.tdpWatts ?? "",
      峰值功耗W: spec.ptpMaxWatts ?? "",
      额定功率W: spec.ratedWatts ?? "",
      "12VHPWR口数": spec.twelveVhpwr ?? "",
      PCIe8pin口数: spec.pcie8pin ?? "",
      电源认证: spec.rating ?? "",
      模组类型: spec.modular ?? "",
      散热类型: coolerType,
      支持插槽: (spec.supportedSockets ?? []).join(";"),
      散热高度mm: entry.category === "cooler" ? spec.heightMm ?? "" : "",
      冷排mm: spec.radiatorMm ?? "",
      机箱风格: spec.caseStyle ?? "",
      显卡限长mm: spec.maxGpuLengthMm ?? "",
      散热限高mm: spec.maxCoolerHeightMm ?? "",
      档位: spec.tier ?? "",
      性能分: spec.perfScore ?? "",
    };
    lines.push(ECOMMERCE_CSV_HEADERS.map((header) => csvEscape(row[header])).join(","));
  }
  return `\uFEFF${lines.join("\r\n")}\r\n`;
}

export type ParsedEcommerceRow = {
  rowNumber: number;
  id: string;
  category: BuildItemCategory;
  manufacturer: string | null;
  name: string;
  nameZh: string | null;
  aliases: string[];
  color: string | null;
  tags: string[];
  refPriceCents: number | null;
  priceChannel: string | null;
  priceUpdatedAt: string | null;
  marketStatus: CatalogMarketStatus;
  refUrl: string | null;
  spec: Record<string, unknown>;
};

export type ParseEcommerceCsvResult =
  | { ok: true; rows: ParsedEcommerceRow[] }
  | { ok: false; errors: Array<{ rowNumber: number; messages: string[] }> };

/** 逐行严格解析电商 CSV：任何一行出错整包拒绝并指出行号与原因 */
export function parseEcommerceCsv(csvText: string): ParseEcommerceCsvResult {
  const table = parseCsv(csvText);
  if (table.length === 0) return { ok: true, rows: [] };

  const headerRow = table[0]!.map((cell) => cell.trim());
  const indexByHeader = new Map<string, number>();
  headerRow.forEach((header, idx) => indexByHeader.set(header, idx));

  const missingHeaders = (["SKU编号", "类别", "商品名称"] as const).filter(
    (header) => !indexByHeader.has(header),
  );
  if (missingHeaders.length > 0) {
    return {
      ok: false,
      errors: [{ rowNumber: 1, messages: [`缺少必填表头：${missingHeaders.join("、")}`] }],
    };
  }

  const rows: ParsedEcommerceRow[] = [];
  const rowErrors: Array<{ rowNumber: number; messages: string[] }> = [];

  for (let i = 1; i < table.length; i += 1) {
    const rawRow = table[i]!;
    if (rawRow.every((cell) => cell.trim() === "")) continue;
    const rowNumber = i + 1;
    const errors: string[] = [];

    const col = (header: HeaderName): string | undefined => {
      const idx = indexByHeader.get(header);
      if (idx === undefined) return undefined;
      return rawRow[idx]?.trim() || undefined;
    };

    const id = col("SKU编号");
    if (!id) errors.push("SKU编号为空");
    else if (id.length > 80) errors.push("SKU编号超过 80 字符");

    const name = col("商品名称");
    if (!name) errors.push("商品名称为空");
    else if (name.length > 160) errors.push("商品名称超过 160 字符");

    const categoryRaw = col("类别");
    const category = categoryRaw ? ZH_TO_CATEGORY[categoryRaw.toLowerCase()] : undefined;
    if (!category) {
      errors.push(`类别无法识别（填了"${categoryRaw ?? ""}"，可用：CPU/主板/显卡/内存/固态/电源/散热器/机箱）`);
    }

    const marketStatus = parseMarketStatusLabel(col("上架状态"));
    if (!marketStatus) {
      errors.push(`上架状态无法识别（填了"${col("上架状态")}"，可用：在售/下架/草稿）`);
    }

    const refUrl = col("商品链接") ?? null;
    if (refUrl && !/^https?:\/\//i.test(refUrl)) {
      errors.push(`商品链接需要 http/https URL（填了"${refUrl}"）`);
    }

    const refPriceCents = parsePriceYuanToCents(col("参考价(元)"), errors);
    const priceUpdatedAt = col("报价日期") ?? null;
    if (priceUpdatedAt && !/^\d{4}-\d{2}-\d{2}/.test(priceUpdatedAt)) {
      errors.push(`报价日期需要 YYYY-MM-DD 格式（填了"${priceUpdatedAt}"）`);
    }

    if (!category || !id || !name || !marketStatus) {
      rowErrors.push({ rowNumber, messages: errors });
      continue;
    }

    const spec: Record<string, unknown> = {};
    const socket = col("插槽");
    if (socket) spec.socket = normalizeSocketValue(socket);
    const chipset = col("芯片组");
    if (chipset) spec.chipset = chipset;
    const gpuChip = col("显卡芯片");
    if (gpuChip) spec.gpuChip = gpuChip;

    const formRaw = col("板型");
    if (formRaw) {
      const parts = splitSemi(formRaw);
      const normalized = parts.map(normalizeFormFactorLoose);
      if (normalized.some((item) => item === undefined)) {
        errors.push(`板型无法识别（填了"${formRaw}"，可用：ATX/mATX/ITX/E-ATX）`);
      } else if (category === "motherboard") {
        if (normalized.length > 1) errors.push("主板板型只能填一个");
        else spec.formFactor = normalized[0];
      } else if (category === "case") {
        spec.supportedFormFactors = [...new Set(normalized as string[])];
      }
    }

    const ddrRaw = col("内存代际")?.toUpperCase();
    if (ddrRaw) {
      if (ddrRaw === "DDR4" || ddrRaw === "DDR5") {
        if (category === "motherboard") spec.ramType = ddrRaw;
        else if (category === "ram") spec.ddrType = ddrRaw;
      } else {
        errors.push(`内存代际只支持 DDR4/DDR5（填了"${ddrRaw}"）`);
      }
    }

    const setPos = (key: string, header: HeaderName) => {
      const value = parseOptionalInt(col(header), header, errors, { positive: true });
      if (value !== undefined) spec[key] = value;
    };
    const setCount = (key: string, header: HeaderName) => {
      const value = parseOptionalInt(col(header), header, errors);
      if (value !== undefined) spec[key] = value;
    };

    if (category === "ram") {
      setPos("sticks", "内存条数");
      setPos("capacityGb", "内存容量GB");
      setPos("speedMhz", "内存频率MHz");
    }
    if (category === "storage") {
      const ifaceRaw = col("SSD接口")?.toLowerCase();
      if (ifaceRaw) {
        if (ifaceRaw.includes("nvme") || ifaceRaw === "m.2" || ifaceRaw === "m2") spec.interface = "m2_nvme";
        else if (ifaceRaw.includes("sata")) spec.interface = "sata";
        else errors.push(`SSD接口只支持 NVMe/SATA（填了"${col("SSD接口")}"）`);
      }
      setPos("capacityGb", "SSD容量GB");
      setPos("pcieGen", "PCIe代际");
    }
    if (category === "motherboard") {
      setPos("ramSlots", "内存插槽数");
      setCount("m2Slots", "M.2槽数");
      setCount("sataPorts", "SATA口数");
      setCount("pcieX16Slots", "PCIe x16槽数");
    }
    if (category === "gpu") {
      setPos("lengthMm", "显卡长度mm");
      setPos("vramGb", "显存GB");
      setPos("tdpWatts", "TDP功耗W");
      setCount("twelveVhpwr", "12VHPWR口数");
      setCount("pcie8pin", "PCIe8pin口数");
    }
    if (category === "cpu") {
      setPos("tdpWatts", "TDP功耗W");
      setPos("ptpMaxWatts", "峰值功耗W");
    }
    if (category === "psu") {
      setPos("ratedWatts", "额定功率W");
      setCount("twelveVhpwr", "12VHPWR口数");
      setCount("pcie8pin", "PCIe8pin口数");
      const rating = col("电源认证");
      if (rating) spec.rating = rating;
      const modular = col("模组类型");
      if (modular) spec.modular = modular;
    }
    if (category === "cooler") {
      const coolerTypeRaw = col("散热类型")?.toLowerCase();
      if (coolerTypeRaw) {
        if (coolerTypeRaw === "风冷" || coolerTypeRaw === "air") spec.coolerType = "air";
        else if (coolerTypeRaw === "水冷" || coolerTypeRaw === "aio") spec.coolerType = "aio";
        else errors.push(`散热类型只支持 风冷/水冷（填了"${col("散热类型")}"）`);
      }
      const sockets = splitSemi(col("支持插槽")).map(normalizeSocketValue);
      if (sockets.length > 0) spec.supportedSockets = [...new Set(sockets)];
      setPos("heightMm", "散热高度mm");
      setPos("radiatorMm", "冷排mm");
    }
    if (category === "case") {
      const style = col("机箱风格");
      if (style) spec.caseStyle = style;
      setPos("maxGpuLengthMm", "显卡限长mm");
      setPos("maxCoolerHeightMm", "散热限高mm");
    }

    setCount("tier", "档位");
    setCount("perfScore", "性能分");

    if (errors.length === 0) {
      const parsedSpec = specSchemaByCategory[category].safeParse(spec);
      if (!parsedSpec.success) {
        errors.push(`规格校验失败：${parsedSpec.error.issues.map((issue) => issue.message).join("；")}`);
      } else {
        const hasChinese = /[\u4e00-\u9fff]/.test(name);
        rows.push({
          rowNumber,
          id,
          category: buildItemCategorySchema.parse(category),
          manufacturer: col("品牌") ?? null,
          name,
          nameZh: hasChinese ? name : null,
          aliases: splitSemi(col("别名")),
          color: col("颜色") ?? null,
          tags: splitSemi(col("卖点标签")),
          refPriceCents,
          priceChannel: col("价格渠道") ?? null,
          priceUpdatedAt,
          marketStatus,
          refUrl,
          spec: parsedSpec.data,
        });
      }
    }

    if (errors.length > 0) rowErrors.push({ rowNumber, messages: errors });
  }

  if (rowErrors.length > 0) return { ok: false, errors: rowErrors };
  return { ok: true, rows };
}
