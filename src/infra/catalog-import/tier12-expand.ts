import { specSchemaByCategory, type SpecRecord } from "@/domain/build/specs";
import type { BuildItemCategory } from "@/domain/build/types";
import { REQUIRED_FIELDS_BY_CATEGORY } from "@/domain/catalog/audit";
import { matchTier12Brand } from "@/domain/catalog/brands";
import { resolveGeneration } from "@/domain/catalog/generations";
import { mapSourceRecord } from "./map";

/**
 * 一二线品牌 BuildCores OpenDB 增强提取器（纯函数，独立于 map.ts）。
 *
 * 纪律：
 * - 不修改 map.ts 既有返回结构（保留全部既有单测断言）；
 * - 只忠实提取源 JSON 里已有且无歧义的事实字段，拿不准的字段一律留空（绝不猜）；
 * - 主板 m2_slots 严格执行连字符安全阀与 Key-E 排除，拒绝脏展开；
 * - 仅放行现代消费级（legacy / out_of_scope / 非消费级功率与容量一律拦截）。
 */

export type Tier12ExpandedEntry = {
  id: string;
  category: BuildItemCategory;
  name: string;
  aliases: string[];
  manufacturer: string;
  series: string | null;
  variant: string | null;
  mpn: string | null;
  color: string | null;
  tags: string[];
  spec: SpecRecord;
};

type Raw = Record<string, unknown>;

const CHIPSET_SHAPE = /^[A-Z]{1,3}\d{2,4}[A-Z]{0,2}$/;
const ALLOWED_SOCKETS = new Set(["AM5", "AM4", "LGA1851", "LGA1700"]);
const MODERN_COOLER_SOCKETS = new Set(["AM5", "LGA1700", "LGA1851"]);

function asRecord(value: unknown): Raw {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Raw) : {};
}

function posInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.round(value) : undefined;
}

function str(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function extractColor(raw: Raw): string | null {
  const colors = raw.color;
  if (!Array.isArray(colors) || colors.length === 0) return null;
  const cleaned = colors
    .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
    .map((item) => item.trim().toUpperCase());
  if (cleaned.length === 0) return null;
  if (cleaned.every((c) => c === "WHITE" || c === "SILVER") && cleaned.includes("WHITE")) return "白色";
  if (cleaned.length === 1 && cleaned[0] === "WHITE") return "白色";
  if (cleaned.every((c) => c === "BLACK" || c === "GREY" || c === "GRAY") && cleaned.includes("BLACK")) return "黑色";
  if (cleaned.length === 1 && cleaned[0] === "BLACK") return "黑色";
  return null;
}

function normalizeChipset(value: unknown): string | undefined {
  const raw = str(value);
  if (!raw) return undefined;
  const cleaned = raw
    .replace(/^(?:AMD|INTEL)[\s-]+/i, "")
    .replace(/\s+/g, "")
    .toUpperCase();
  return CHIPSET_SHAPE.test(cleaned) ? cleaned : undefined;
}

function normalizeGpuChip(value: unknown): string | undefined {
  const raw = str(value);
  if (!raw) return undefined;
  const cleaned = raw
    .replace(/^(?:NVIDIA|AMD|INTEL)\s+/i, "")
    .replace(/^GeForce\s+/i, "")
    .replace(/^Radeon(?=\s+RX\s)/i, "")
    .trim();
  return cleaned.length > 0 && cleaned.length <= 40 ? cleaned : undefined;
}

/**
 * 主板 m2_slots 安全阀：
 * - 任一条目 size 含连字符区间（如 2242-2260 / 2580-25110）判定为上游旧式展开脏数据，整块留空；
 * - 仅统计 key 为空或含 "M"（明确排除 Key-E 无线网卡槽）的物理 M.2 槽；
 * - 结果必须在 [1, 6] 合理区间，越界留空。
 */
export function safeExtractM2Slots(m2Slots: unknown): number | undefined {
  if (!Array.isArray(m2Slots) || m2Slots.length === 0) return undefined;
  let mKeyCount = 0;
  for (const item of m2Slots) {
    const slot = asRecord(item);
    const size = typeof slot.size === "string" ? slot.size.trim() : "";
    if (/\d{4}-\d{4}/.test(size)) return undefined;
    const key = typeof slot.key === "string" ? slot.key.trim().toUpperCase() : "";
    if (!key || key.includes("M")) {
      mKeyCount += 1;
    }
  }
  return mKeyCount >= 1 && mKeyCount <= 6 ? mKeyCount : undefined;
}

function formatCapacityTag(capacityGb: number): string {
  if (capacityGb >= 1000 && capacityGb % 1024 === 0) return `${capacityGb / 1024}TB`;
  if (capacityGb >= 1000 && capacityGb % 1000 === 0) return `${capacityGb / 1000}TB`;
  return `${capacityGb}GB`;
}

function mapPsuRating(value: unknown): string | undefined {
  const raw = str(value)?.toLowerCase();
  if (!raw) return undefined;
  if (raw.includes("titanium")) return "80PLUS 钛金";
  if (raw.includes("platinum")) return "80PLUS 白金";
  if (raw.includes("gold")) return "80PLUS 金牌";
  if (raw.includes("silver")) return "80PLUS 银牌";
  if (raw.includes("bronze")) return "80PLUS 铜牌";
  return undefined;
}

function mapPsuModular(value: unknown): string | undefined {
  const raw = str(value)?.toLowerCase();
  if (!raw) return undefined;
  if (raw.includes("full")) return "全模组";
  if (raw.includes("semi")) return "半模组";
  if (raw.includes("non")) return "非模组";
  return undefined;
}

function mapCaseStyle(formFactor: unknown, name: string): string | undefined {
  if (/o11|vision|y70|y60|panoramic|海景房|全景/i.test(name)) return "海景房";
  const raw = str(formFactor)?.toLowerCase();
  if (!raw) return undefined;
  if (raw.includes("mini itx") || raw.includes("mini-itx")) return "ITX";
  if (raw.includes("microatx") || raw.includes("micro atx")) return "mATX紧凑";
  if (raw.includes("full tower")) return "全塔";
  if (raw.includes("mid tower")) return "中塔";
  return undefined;
}

function passesModernGate(category: BuildItemCategory, spec: SpecRecord): boolean {
  const required = REQUIRED_FIELDS_BY_CATEGORY[category];
  if (!required.every((field) => spec[field as keyof SpecRecord] !== undefined && spec[field as keyof SpecRecord] !== null)) {
    return false;
  }
  const gen = resolveGeneration(category, spec as Record<string, unknown>);
  if (gen?.status === "legacy" || gen?.status === "out_of_scope") return false;

  switch (category) {
    case "cpu":
      return typeof spec.socket === "string" && ALLOWED_SOCKETS.has(spec.socket);
    case "motherboard":
      return typeof spec.socket === "string" && ALLOWED_SOCKETS.has(spec.socket);
    case "gpu":
      return gen?.status === "current" || gen?.status === "prior";
    case "ram":
      return (spec.ddrType === "DDR4" || spec.ddrType === "DDR5") && typeof spec.capacityGb === "number" && spec.capacityGb >= 16;
    case "storage":
      return typeof spec.capacityGb === "number" && spec.capacityGb >= 500;
    case "psu":
      return typeof spec.ratedWatts === "number" && spec.ratedWatts >= 500 && spec.ratedWatts <= 1650;
    case "cooler":
      return Array.isArray(spec.supportedSockets) && spec.supportedSockets.some((s) => MODERN_COOLER_SOCKETS.has(s));
    case "case":
      return typeof spec.maxGpuLengthMm === "number" && spec.maxGpuLengthMm >= 250;
  }
}

export function extractTier12BuildcoresEntry(
  category: BuildItemCategory,
  rawInput: unknown,
): Tier12ExpandedEntry | null {
  const raw = asRecord(rawInput);
  const metadata = asRecord(raw.metadata);
  const name = str(metadata.name);
  if (!name || name.length > 160) return null;

  const brand = matchTier12Brand(str(metadata.manufacturer), name);
  if (!brand) return null;

  const mapped = mapSourceRecord(category, raw);
  if (mapped.status !== "ok") return null;

  const spec: SpecRecord = { ...(mapped.entry.spec as SpecRecord) };
  const color = extractColor(raw);
  const tags = new Set<string>();
  if (color) tags.add(color);

  if (category === "motherboard") {
    const chipset = normalizeChipset(raw.chipset);
    if (chipset) spec.chipset = chipset;
    const m2Slots = safeExtractM2Slots(raw.m2_slots);
    if (m2Slots !== undefined) spec.m2Slots = m2Slots;
    const wireless = str(raw.wireless_networking);
    if (wireless && !/^none$/i.test(wireless)) tags.add("WiFi");
    if (raw.back_connect_connectors === true) tags.add("背插支持");
  }

  if (category === "gpu") {
    const gpuChip = normalizeGpuChip(raw.chipset);
    if (gpuChip) spec.gpuChip = gpuChip;
    const vramGb = posInt(raw.memory);
    if (vramGb !== undefined) {
      spec.vramGb = vramGb;
      tags.add(`${vramGb}GB显存`);
    }
    const cooling = str(raw.cooling);
    if (cooling) {
      if (/3\s*fans?/i.test(cooling)) tags.add("三风扇");
      else if (/2\s*fans?/i.test(cooling)) tags.add("双风扇");
    }
  }

  if (category === "ram") {
    const capacityGb = posInt(raw.capacity);
    if (capacityGb !== undefined) {
      spec.capacityGb = capacityGb;
      tags.add(`${capacityGb}GB`);
    }
    const speedMhz = posInt(raw.speed);
    if (speedMhz !== undefined) spec.speedMhz = speedMhz;
    if (typeof raw.rgb === "boolean") {
      spec.rgb = raw.rgb;
      if (raw.rgb) tags.add("RGB");
    }
    if (spec.ddrType) tags.add(spec.ddrType);
  }

  if (category === "storage") {
    const capacityGb = posInt(raw.capacity);
    if (capacityGb !== undefined) {
      spec.capacityGb = capacityGb;
      tags.add(formatCapacityTag(capacityGb));
    }
    const iface = str(raw.interface);
    if (iface) {
      const genMatch = iface.match(/PCIe\s*(\d)\./i);
      if (genMatch) {
        const gen = Number(genMatch[1]);
        if (gen >= 3 && gen <= 6) {
          spec.pcieGen = gen;
          tags.add(`PCIe${gen}.0`);
        }
      }
    }
  }

  if (category === "psu") {
    const rating = mapPsuRating(raw.efficiency_rating);
    if (rating) {
      spec.rating = rating;
      tags.add(rating);
    }
    const modular = mapPsuModular(raw.modular);
    if (modular) {
      spec.modular = modular;
      tags.add(modular);
    }
    if (/atx\s*3\.1/i.test(name)) {
      spec.atxVersion = "3.1";
      tags.add("ATX3.1");
    } else if (/atx\s*3\.0/i.test(name)) {
      spec.atxVersion = "3.0";
      tags.add("ATX3.0");
    }
  }

  if (category === "cooler") {
    if (raw.water_cooled === true) {
      spec.coolerType = "aio";
      const radiatorMm = posInt(raw.radiator_size);
      if (radiatorMm !== undefined) {
        spec.radiatorMm = radiatorMm;
        tags.add(`${radiatorMm}水冷`);
      } else {
        tags.add("水冷");
      }
    } else if (raw.water_cooled === false) {
      spec.coolerType = "air";
      tags.add("风冷");
    }
  }

  if (category === "case") {
    const style = mapCaseStyle(raw.form_factor, name);
    if (style) {
      spec.caseStyle = style;
      tags.add(style);
    }
    if (raw.has_transparent_side_panel === true) tags.add("侧透");
  }

  const parsedSpec = specSchemaByCategory[category].safeParse(spec);
  if (!parsedSpec.success) return null;
  if (!passesModernGate(category, parsedSpec.data)) return null;

  const partNumbers = Array.isArray(metadata.part_numbers)
    ? metadata.part_numbers.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
    : [];
  // 红线：绝不把裸品牌名（"先马"/"乔思伯"/"ASUS"）塞进 aliases——
  // ranking.ts 的 alias 桶把别名当成"点名了某个具体型号"，放品牌名会让"乔思伯 C99"误命中全系机箱。
  const aliases = [...new Set(partNumbers.slice(0, 3))].filter(
    (alias) => alias.length > 0 && alias.length <= 80,
  );

  return {
    id: mapped.entry.id,
    category,
    name,
    aliases,
    manufacturer: brand.canonical,
    series: str(metadata.series) ?? null,
    variant: str(metadata.variant) ?? null,
    mpn: partNumbers[0] ?? null,
    color,
    tags: [...tags].slice(0, 10),
    spec: parsedSpec.data,
  };
}
