import { specSchemaByCategory, type SpecRecord } from "@/domain/build/specs";
import { decodeHtml, type FieldEvidence } from "./contract";
import { normalizeSocket, withinPlausible } from "./spec-parsers";

/**
 * msi.cn 主板规格页（Nuxt SSR，带标签行）→ RigMate 决策字段。
 *
 * msi.cn 已换 Nuxt 模板，规格是服务端渲染的「带标签行」：
 *   <div class="content__row"><div class="cellTitle">CPU</div>
 *     <div class="cellContent"><div class="cellContent__title">CPU</div><div>…Socket AM5…</div></div></div>
 * 旧适配器找的 `ul#itembox` / `#pdtb .tr` 已不存在（见 CN_CATALOG_AND_LOCALIZATION §3 更正）。
 * `__NUXT__` 载荷里的 motherboardSpec 在 SSR 阶段是空对象，所以这些 HTML 行就是唯一的一手文本。
 * 同一套行结构有两种标签：新页面是英文长行（CPU / Memory / Storage…），
 * AM4 老型号是中文短行（CPU 插槽 / 内存插槽数 / M.2 接口…）。
 *
 * 纪律（与 spec-parsers.ts 一致，不因新模板放松）：
 * - **字段只从它所属的标签行里取**，不做全文搜索——"PCIe 5.0 x16" 里的 16 是 lanes 不是槽数；
 * - 每个值都带「标签: 原文」摘录；取不到的字段进 unparsed，不存在静默的空字段；
 * - 同一行里同一模式出现多个不同数值、或汇总数与逐槽明细对不上 → 判歧义，不取值；
 * - 数量走取值合理区间安全阀，越界丢弃。
 */

export type MsiSpecRow = { title: string; text: string };

/** 每个字段只从这几行取（行标题整行匹配，大小写与空白不敏感） */
const FIELD_ROWS = {
  productName: ["Product Name"],
  chipset: ["Chipset", "芯片组"],
  socket: ["CPU", "CPU 插槽"],
  ramType: ["Memory", "DDR4 内存", "DDR5 内存"],
  ramSlots: ["Memory", "内存插槽数"],
  m2Slots: ["Storage", "M.2 接口"],
  sataPorts: ["Storage", "SATAIII 接口", "SATA 接口"],
  pcieX16Slots: ["Slot", "PCI-E X16"],
  formFactor: ["PCB Info", "尺寸规格"],
} as const satisfies Record<string, readonly string[]>;

export type MsiNuxtBoardField = keyof typeof FIELD_ROWS;

export type MsiNuxtBoard = {
  /** 官网产品名：Product Name 行，没有这一行的老页面取 <title>；都没有为 null */
  productName: string | null;
  productNameSource: "row" | "title" | null;
  rows: MsiSpecRow[];
  /** 只含取到值的决策字段（已过 motherboard schema） */
  spec: SpecRecord;
  evidence: FieldEvidence[];
  /** 没取到值的字段及原因——给报告用，不落库 */
  unparsed: Array<{ field: MsiNuxtBoardField; reason: string }>;
};

type Hit<T> = { value: T; index: number; length: number };

/** 行开标签：class 一定出现，属性顺序不保证，所以不写死 `class` 在首位 */
const TITLE_OPEN = /<div[^>]*\bclass="cellTitle"[^>]*>/g;
const CONTENT_OPEN = /<div[^>]*\bclass="cellContent"[^>]*>/g;

/** 读取一个 `<div …>` 的内部 HTML：按 div 嵌套深度找到与开标签配对的 `</div>` */
function readDivInner(html: string, openTagEnd: number): { inner: string; end: number } | null {
  const tag = /<div\b[^>]*>|<\/div>/gi;
  tag.lastIndex = openTagEnd;
  let depth = 1;
  for (let match = tag.exec(html); match; match = tag.exec(html)) {
    depth += match[0] === "</div>" ? -1 : 1;
    if (depth === 0) return { inner: html.slice(openTagEnd, match.index), end: tag.lastIndex };
  }
  return null;
}

/** 行内 HTML → 文本：`<br>` 保留为换行（板型/产品名只取首段），其余标签压成空格 */
function rowText(innerHtml: string): string {
  return decodeHtml(
    innerHtml
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<[^>]+>/g, " ")
      .replace(/[ \t\f]+/g, " ")
      .replace(/ *\n */g, "\n")
      .replace(/\n{2,}/g, "\n"),
  ).trim();
}

/**
 * 带标签的规格行。值块里有一个只在窄屏显示的 cellContent__title（内容就是行标题的重复），
 * 先把它整块剥掉，剩下的才是规格原文。
 */
export function msiNuxtRows(html: string): MsiSpecRow[] {
  const rows: MsiSpecRow[] = [];
  for (const title of html.matchAll(TITLE_OPEN)) {
    const titleDiv = readDivInner(html, title.index! + title[0].length);
    if (!titleDiv) continue;
    CONTENT_OPEN.lastIndex = titleDiv.end;
    const open = CONTENT_OPEN.exec(html);
    if (!open) continue;
    const content = readDivInner(html, open.index! + open[0].length);
    if (!content) continue;
    const body = content.inner
      .replace(/^\s*<div[^>]*\bclass="cellContent__title"[^>]*>[\s\S]*?<\/div>/, "")
      .trim();
    const title_ = rowText(titleDiv.inner).replace(/\s+/g, " ");
    const text = rowText(body);
    if (title_ === "" || text === "") continue;
    rows.push({ title: title_, text });
  }
  return rows;
}

const titleKey = (title: string): string => title.replace(/\s+/g, " ").trim().toLowerCase();

function rowByTitle(rows: MsiSpecRow[], titles: readonly string[]): MsiSpecRow | undefined {
  const wanted = titles.map(titleKey);
  return rows.find((row) => wanted.includes(titleKey(row.title)));
}

/** 行内 "N x <规格>" 的数量：同一模式出现多个不同数值判歧义，不取 */
function countInRow(text: string, pattern: RegExp): Hit<number> | "ambiguous" | undefined {
  const hits = [...text.matchAll(pattern)];
  if (hits.length === 0) return undefined;
  const values = new Set(hits.map((match) => Number(match[1])));
  if (values.size > 1) return "ambiguous";
  const first = hits[0]!;
  return { value: Number(first[1]), index: first.index ?? 0, length: first[0].length };
}

/** 整行就是一个数字（中文短行："内存插槽数 => 4"） */
function wholeNumber(text: string): Hit<number> | undefined {
  const match = /^\s*(\d+)\s*$/.exec(text);
  return match ? { value: Number(match[1]), index: 0, length: match[1]!.length } : undefined;
}

const FORM_FACTORS: Record<string, "E-ATX" | "ATX" | "mATX" | "ITX"> = {
  "E-ATX": "E-ATX",
  EATX: "E-ATX",
  ATX: "ATX",
  MATX: "mATX",
  MICROATX: "mATX",
  // 微星官网自己的拼写错误（PRO H610M-E DDR4 的"尺寸规格"行），没有别的板型与之形近
  MIRCOATX: "mATX",
  ITX: "ITX",
  MINIITX: "ITX",
};

/** 中文短行里 Intel 插槽只写数字（"CPU 插槽 => 1700"）：只认这些已知触点数，其它数字不猜 */
const INTEL_LGA_PINS = new Set(["1150", "1151", "1155", "1156", "1200", "1366", "1700", "1851", "2011", "2066", "3647"]);

/** 摘录：命中处前后各留一段原文，人能对着官网原行复核 */
function excerptAround(title: string, text: string, hit: Hit<unknown>): string {
  const flat = text.replace(/\s+/g, " ");
  const start = Math.max(0, hit.index - 60);
  const end = Math.min(flat.length, hit.index + hit.length + 80);
  return `${title}: ${flat.slice(start, end)}`.slice(0, 600);
}

function wholeRow(title: string, text: string): string {
  return `${title}: ${text.replace(/\s+/g, " ")}`.slice(0, 600);
}

/**
 * 解析一块主板。页面没有规格行（空壳 / 型号未在中文站发布）返回 null。
 */
export function parseMsiNuxtBoard(html: string): MsiNuxtBoard | null {
  const rows = msiNuxtRows(html);
  if (rows.length === 0) return null;

  const spec: Record<string, unknown> = {};
  const evidence: FieldEvidence[] = [];
  const unparsed: MsiNuxtBoard["unparsed"] = [];
  let productName: string | null = null;
  let productNameSource: MsiNuxtBoard["productNameSource"] = null;

  const put = (field: MsiNuxtBoardField, value: unknown, excerpt: string): void => {
    // 安全阀：越界即丢弃，字段留空——错值比缺字段危险
    if (!withinPlausible(field, value)) {
      unparsed.push({ field, reason: `取值越界已丢弃：${String(value)}` });
      return;
    }
    if (field === "productName") {
      productName = value as string;
      return;
    }
    spec[field] = value;
    evidence.push({ fieldPath: `spec.${field}`, value, excerpt });
  };

  const miss = (field: MsiNuxtBoardField, row: MsiSpecRow | undefined, why = "行内无匹配写法"): void => {
    unparsed.push({
      field,
      reason: row ? `${why}：${wholeRow(row.title, row.text).slice(0, 160)}` : "页面无此规格行",
    });
  };

  const productRow = rowByTitle(rows, FIELD_ROWS.productName);
  const pageTitle = /<title>([^<]*)<\/title>/i.exec(html)?.[1]?.trim() ?? "";
  if (productRow) {
    const firstLine = productRow.text.split("\n")[0]!.trim();
    if (firstLine !== "") {
      put("productName", firstLine, wholeRow(productRow.title, productRow.text));
      productNameSource = "row";
    } else miss("productName", productRow);
  } else if (pageTitle !== "") {
    productName = pageTitle;
    productNameSource = "title";
  } else {
    miss("productName", undefined);
  }

  const chipsetRow = rowByTitle(rows, FIELD_ROWS.chipset);
  if (chipsetRow) {
    // 只认 "AMD B850" / "INTEL B860" / "AMD ® B550 Chipset" 这种厂牌 + 标准型号；自由文本不写
    const match = /\b(?:AMD|INTEL)\s*®?\s*([A-Z]{1,3}\d{2,4}[A-Z]{0,2})\b/i.exec(chipsetRow.text);
    if (match) {
      put(
        "chipset",
        match[1]!.toUpperCase(),
        excerptAround(chipsetRow.title, chipsetRow.text, { value: match[1], index: match.index ?? 0, length: match[0].length }),
      );
    } else miss("chipset", chipsetRow);
  } else {
    miss("chipset", undefined);
  }

  const cpuRow = rowByTitle(rows, FIELD_ROWS.socket);
  if (cpuRow) {
    // 显式写法 "Socket AM5" / "LGA 1700" 优先；中文短行只写触点数时按已知 Intel 插槽还原
    const socket = normalizeSocket(cpuRow.text) ?? (INTEL_LGA_PINS.has(cpuRow.text.trim()) ? `LGA${cpuRow.text.trim()}` : undefined);
    const match = /\b(?:AM[345]|LGA\s?\d{4,5}|\d{4})\b/i.exec(cpuRow.text);
    if (socket && match) {
      put("socket", socket, excerptAround(cpuRow.title, cpuRow.text, { value: socket, index: match.index ?? 0, length: match[0].length }));
    } else miss("socket", cpuRow);
  } else {
    miss("socket", undefined);
  }

  // 内存：英文长行 "4x DDR5 UDIMM, …" / "2x DDR5, …"；中文短行把代次写在标签里（"DDR4 内存"）；
  // 两样都没有的老页面（PRO H610M-E DDR4）代次只出现在官网型号名尾部
  const memoryRow = rowByTitle(rows, FIELD_ROWS.ramType);
  const ramSlotsRow = rowByTitle(rows, FIELD_ROWS.ramSlots);
  if (memoryRow) {
    // 条数与代次必须出自同一处写法
    const dimm = countInRow(memoryRow.text, /(\d+)\s*x\s*DDR([45])\b/gi);
    const typeFromTitle = /^DDR([45])\s*内存$/i.exec(memoryRow.title)?.[1];
    if (dimm !== undefined && dimm !== "ambiguous") {
      const dimmType = /\d\s*x\s*DDR([45])\b/i.exec(memoryRow.text)![1]!;
      const excerpt = excerptAround(memoryRow.title, memoryRow.text, dimm);
      put("ramSlots", dimm.value, excerpt);
      put("ramType", `DDR${dimmType}`, excerpt);
    } else if (typeFromTitle) {
      put("ramType", `DDR${typeFromTitle}`, wholeRow(memoryRow.title, memoryRow.text));
      const count = wholeNumber(memoryRow.text) ?? (ramSlotsRow ? wholeNumber(ramSlotsRow.text) : undefined);
      if (count) put("ramSlots", count.value, wholeRow(ramSlotsRow?.title ?? memoryRow.title, ramSlotsRow?.text ?? memoryRow.text));
      else miss("ramSlots", ramSlotsRow ?? memoryRow);
    } else {
      miss("ramSlots", memoryRow);
      miss("ramType", memoryRow);
    }
  } else {
    const ramSlotsOnly = ramSlotsRow ? wholeNumber(ramSlotsRow.text) : undefined;
    if (ramSlotsOnly) put("ramSlots", ramSlotsOnly.value, wholeRow(ramSlotsRow!.title, ramSlotsRow!.text));
    else miss("ramSlots", undefined);
    const nameType = /\bDDR([45])$/.exec(productName ?? "")?.[1];
    if (nameType) put("ramType", `DDR${nameType}`, `${productRow?.title ?? "Product Name"}: ${productName}`);
    else miss("ramType", undefined, "页面无内存行，型号名也没带 DDR 代次");
  }

  // 只认 "(Qty)" 汇总写法——"supports up to PCIe 5.0 x4" 里的 4 是 lanes，不是槽；
  // 汇总数还要与逐槽明细（M.2_1 … M.2_n）对得上，对不上说明含扩展卡或页面自相矛盾，不取。
  // 例外：页面自己写明了板载数（"Supports onboard 5x M.2 slots and additional 2x … via M.2 card"），
  // 那就是板载槽的权威说法，以它为准——我们的 m2Slots 口径是板载槽数。
  const storageRow = rowByTitle(rows, FIELD_ROWS.m2Slots);
  const legacyM2Row = rowByTitle(rows, FIELD_ROWS.m2Slots.slice(1));
  const m2Row = legacyM2Row ?? storageRow;
  if (m2Row) {
    const onboard = /Supports onboard (\d+)x M\.2 slots/i.exec(m2Row.text);
    const count =
      onboard !== null
        ? { value: Number(onboard[1]), index: onboard.index ?? 0, length: onboard[0].length }
        : legacyM2Row
          ? wholeNumber(legacyM2Row.text)
          : countInRow(m2Row.text, /(\d+)\s*x\s*M\.2\s*\(Qty\)/gi);
    if (count === undefined || count === "ambiguous") miss("m2Slots", m2Row);
    else {
      const slotsListed = new Set([...m2Row.text.matchAll(/\bM\.?2_(\d+)/gi)].map((match) => match[1])).size;
      if (onboard === null && slotsListed > 0 && slotsListed !== count.value) {
        miss("m2Slots", m2Row, `汇总 "${count.value}x M.2 (Qty)" 与逐槽明细 M.2_1…M.2_${slotsListed} 对不上`);
      } else put("m2Slots", count.value, excerptAround(m2Row.title, m2Row.text, count));
    }
  } else {
    miss("m2Slots", undefined);
  }

  const sataRow = rowByTitle(rows, FIELD_ROWS.sataPorts.slice(1)) ?? storageRow;
  if (sataRow) {
    const legacy = FIELD_ROWS.sataPorts.slice(1).map(titleKey).includes(titleKey(sataRow.title));
    const count = legacy ? wholeNumber(sataRow.text) : countInRow(sataRow.text, /(\d+)\s*x\s*SATA\s*6G(?:b\/s)?\s*\(Qty\)/gi);
    if (count === undefined || count === "ambiguous") miss("sataPorts", sataRow);
    else put("sataPorts", count.value, excerptAround(sataRow.title, sataRow.text, count));
  } else {
    miss("sataPorts", undefined);
  }

  const slotRow = rowByTitle(rows, FIELD_ROWS.pcieX16Slots);
  if (slotRow) {
    const legacy = titleKey(slotRow.title) === titleKey(FIELD_ROWS.pcieX16Slots[1]!);
    // 英文长行：数量在 "PCI-E x16" 之前才算槽数——"PCI_E1 Gen PCIe 5.0 supports up to x16" 不匹配
    const count = legacy
      ? wholeNumber(slotRow.text)
      : countInRow(slotRow.text, /(\d+)\s*x\s*PCI-?E\s*x16\b/gi);
    if (count === undefined || count === "ambiguous") miss("pcieX16Slots", slotRow);
    else put("pcieX16Slots", count.value, excerptAround(slotRow.title, slotRow.text, count));
  } else {
    miss("pcieX16Slots", undefined);
  }

  const pcbRow = rowByTitle(rows, FIELD_ROWS.formFactor);
  if (pcbRow) {
    // 板型是这一行的首段；三围（"243.84mmx243.84mm"）不参与
    const firstLine = pcbRow.text.split("\n")[0]!.trim();
    const formFactor = FORM_FACTORS[firstLine.toUpperCase().replace(/[\s-]+/g, "")];
    if (formFactor) put("formFactor", formFactor, wholeRow(pcbRow.title, pcbRow.text));
    else miss("formFactor", pcbRow);
  } else {
    miss("formFactor", undefined);
  }

  return {
    productName,
    productNameSource,
    rows,
    spec: specSchemaByCategory.motherboard.parse(spec) as SpecRecord,
    evidence,
    unparsed,
  };
}
