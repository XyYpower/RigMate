import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { arrayKeyOf, HWAGENT_FILES, ssdArrayOf } from "../src/infra/catalog-import/hwagent/map";
import { applyHwagentCorrections, loadHwagentReview } from "../src/infra/catalog-import/hwagent/review";

/**
 * hw-agent 数据集 × BuildCores OpenDB 交叉比对（只读诊断）。
 *
 * hw-agent 数据集没有逐条出处，本脚本拿另一份独立的结构化库（BuildCores，ODC-By）
 * 做三件事：
 *   1. 身份比对：hw-agent 型号在 BuildCores 里找不到 → 可能是不存在的型号（采集幻觉）；
 *      品牌在 BuildCores 有收录、型号却找不到 → 可疑度更高；
 *   2. 字段比对：两源都有的数值字段不一致 → 列出双方取值，交人工裁定；
 *   3. 枚举检查：芯片组/插槽不在已知型号集合里 → 直接标红。
 *
 * "找不到"不等于"错误"：大陆特供型号（七彩虹/铭瑄/国行 GPU）BuildCores 本来就少。
 * 输出是复核线索，不是裁定；裁定写进 data/catalog/hwagent-review.json。
 *
 * 用法：npm run catalog:crosscheck-hw   （报告写 data/report/hwagent-crosscheck.json）
 */

const HW_DIR = "data/catalog/hwagent";
const BC_DIR = process.env.RIGMATE_BUILDCORES_OPENDB_DIR ?? "data/buildcores-open-db/open-db";
const OUT = "data/report/hwagent-crosscheck.json";

type Raw = Record<string, unknown>;

/** 安全取子对象：非对象一律当空对象（两份数据都是无类型 JSON） */
const rec = (value: unknown): Raw => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Raw) : {});

const alnum = (value: unknown): string =>
  String(value ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "");

const stripVendor = (value: unknown): string =>
  String(value ?? "")
    .replace(/^(?:NVIDIA|AMD|Intel)\s+/i, "")
    .replace(/^GeForce\s+/i, "")
    .replace(/^Radeon(?=\s+RX\s)/i, "")
    // 公版/FE 是板卡形态，不是芯片名：比对芯片级事实前剥掉
    .replace(/[（(].*$/, "")
    .replace(/\b(founders edition|reference|fe|公版)\b.*$/i, "")
    .trim();

const containsToken = (hay: string, token: string): boolean =>
  new RegExp(`(^|[^a-z0-9])${token}([^a-z0-9]|$)`).test(hay);

/** CPU 型号数字：第一个含数字且长度 ≥3 的词元（9950x3d2 / 265k / 12400f / 7995wx） */
function cpuModelToken(model: unknown): string | null {
  const tokens = String(model ?? "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  return tokens.find((token) => /\d/.test(token) && token.length >= 3) ?? null;
}

function loadJsonDir(dir: string): Raw[] {
  if (!existsSync(dir)) throw new Error(`BuildCores 目录不存在：${dir}`);
  return readdirSync(dir)
    .filter((file) => file.endsWith(".json"))
    .flatMap((file) => {
      try {
        return [JSON.parse(readFileSync(join(dir, file), "utf8")) as Raw];
      } catch {
        return [];
      }
    });
}

function loadHwagent(): { cpu: Raw[]; gpu: Raw[]; motherboard: Raw[] } {
  const review = loadHwagentReview();
  const out = { cpu: [] as Raw[], gpu: [] as Raw[], motherboard: [] as Raw[] };
  for (const file of HWAGENT_FILES) {
    const data = JSON.parse(readFileSync(join(HW_DIR, file), "utf8")) as Raw;
    const { key, hwCategory } = arrayKeyOf(file);
    const lists: Array<[unknown[], string]> = [[(data[key] as unknown[]) ?? [], hwCategory]];
    if (file === "ram_ssd_full.json") lists.push([ssdArrayOf(data), "storage"]);
    for (const [records, category] of lists) {
      if (category !== "cpu" && category !== "gpu" && category !== "motherboard") continue;
      for (const record of records) {
        const raw = record as Raw;
        const sourceId = String(raw.id ?? "");
        if (review.quarantineBySourceId.has(sourceId)) continue;
        out[category as keyof typeof out].push(applyHwagentCorrections(review, raw, sourceId).record);
      }
    }
  }
  return out;
}

type Finding = Record<string, unknown> & { id: string; name: string };

function main(): void {
  const hw = loadHwagent();
  const bcCpu = loadJsonDir(join(BC_DIR, "CPU"));
  const bcGpu = loadJsonDir(join(BC_DIR, "GPU"));
  const bcMobo = loadJsonDir(join(BC_DIR, "Motherboard"));

  const identityUnmatched: Finding[] = [];
  const fieldMismatches: Finding[] = [];
  const enumViolations: Finding[] = [];

  const nearNumber = (a: number, b: number, tolerance: number): boolean => Math.abs(a - b) <= tolerance;
  const pushMismatch = (id: string, name: string, field: string, hwValue: unknown, bcValue: unknown) =>
    fieldMismatches.push({ id, name, field, hwagent: hwValue, buildcores: bcValue });

  // ---------- 枚举检查 ----------
  const bcChipsets = new Set(bcMobo.map((m) => alnum(String(m.chipset ?? "").replace(/^(?:AMD|Intel)\s+/i, ""))));
  const bcSockets = new Set(bcMobo.map((m) => alnum(m.socket)).concat(bcCpu.map((c) => alnum(c.socket))));
  for (const m of hw.motherboard) {
    const chipset = alnum(String(m.chipset ?? "").replace(/[（(].*$/, ""));
    if (chipset && !bcChipsets.has(chipset)) {
      enumViolations.push({ id: String(m.id), name: String(m.name_cn ?? ""), kind: "chipset_not_in_buildcores", value: chipset });
    }
    const socket = alnum(m.socket);
    if (socket && !bcSockets.has(socket)) {
      enumViolations.push({ id: String(m.id), name: String(m.name_cn ?? ""), kind: "socket_not_in_buildcores", value: socket });
    }
  }
  for (const c of hw.cpu) {
    const socket = alnum(c.socket);
    if (socket && !bcSockets.has(socket)) {
      enumViolations.push({ id: String(c.id), name: String(c.name_cn ?? ""), kind: "socket_not_in_buildcores", value: socket });
    }
  }
  for (const g of hw.gpu) {
    if (/^GTX 20/i.test(stripVendor(g.model))) {
      enumViolations.push({ id: String(g.id), name: String(g.name_cn ?? ""), kind: "gtx_20_series_naming", value: g.model });
    }
  }

  // ---------- 主板：身份 + 字段 ----------
  const MOBO_BRANDS_IN_BUILDCORES = new Set(
    bcMobo.map((m) => alnum(rec(m.metadata).manufacturer)).filter(Boolean),
  );
  const BRAND_ZH_TO_EN: Record<string, string> = {
    微星: "msi", 华硕: "asus", 技嘉: "gigabyte", 华擎: "asrock", 七彩虹: "colorful",
    铭瑄: "maxsun", 昂达: "onda", 盈通: "yeston", 精粤: "jginyue", PNY: "pny",
  };
  for (const m of hw.motherboard) {
    const id = String(m.id ?? "");
    const name = String(m.name_cn ?? "");
    const key = alnum(m.name_en ?? m.model ?? name);
    const brandEn = BRAND_ZH_TO_EN[String(m.brand_cn ?? "")] ?? alnum(m.brand_cn);
    const brandPresent = brandEn ? [...MOBO_BRANDS_IN_BUILDCORES].some((b) => b.includes(brandEn) || brandEn.includes(b)) : false;
    // 芯片组也必须一致：型号子串匹配太松（同名不同代、地区版），用芯片组把记录钉死
    const chipsetKey = alnum(String(m.chipset ?? "").replace(/[（(].*$/, ""));
    const hits =
      key.length >= 8
        ? bcMobo.filter((b) => alnum(rec(b.metadata).name).includes(key) && alnum(String(b.chipset ?? "").replace(/^(?:AMD|Intel)\s+/i, "")) === chipsetKey)
        : [];
    if (hits.length === 0) {
      identityUnmatched.push({ id, name, category: "motherboard", key, brandPresentInBuildcores: brandPresent });
      continue;
    }
    const b = hits[0];
    const memory = rec(b.memory);
    const specOf = (field: string) => m[field];
    if (typeof memory.slots === "number" && typeof specOf("dimm_slots") === "number" && memory.slots !== specOf("dimm_slots")) {
      pushMismatch(id, name, "dimm_slots", specOf("dimm_slots"), memory.slots);
    }
    const m2 = Array.isArray(b.m2_slots) ? b.m2_slots.length : undefined;
    if (m2 !== undefined && m2 >= 1 && m2 <= 6 && typeof specOf("m2_slots") === "number" && m2 !== specOf("m2_slots")) {
      pushMismatch(id, name, "m2_slots", specOf("m2_slots"), m2);
    }
    const sata = rec(b.storage_devices).sata_6_gb_s;
    if (typeof sata === "number" && sata > 0 && typeof specOf("sata_ports") === "number" && sata !== specOf("sata_ports")) {
      pushMismatch(id, name, "sata_ports", specOf("sata_ports"), sata);
    }
    const ramType = String(memory.ram_type ?? "").toUpperCase();
    if (ramType && specOf("ddr") && !String(specOf("ddr")).toUpperCase().includes(ramType)) {
      pushMismatch(id, name, "ddr", specOf("ddr"), ramType);
    }
    const socket = alnum(b.socket);
    if (socket && socket !== alnum(specOf("socket"))) {
      pushMismatch(id, name, "socket", specOf("socket"), b.socket);
    }
  }

  // ---------- CPU：身份 + 字段 ----------
  const bcCpuHay = bcCpu.map((c) => ({
    record: c,
    hay: [
      rec(c.metadata).name,
      ...(Array.isArray(rec(c.metadata).part_numbers) ? (rec(c.metadata).part_numbers as unknown[]) : []),
      rec(c.general_product_information).manufacturer_url,
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase(),
  }));
  for (const c of hw.cpu) {
    const id = String(c.id ?? "");
    const name = String(c.name_cn ?? "");
    const token = cpuModelToken(c.model);
    // 型号数字会跨厂撞车（AMD Ryzen 9 9900X ↔ Intel Core i9-9900X；Ryzen 7 9700F ↔ Core i7-9700F）：
    // 命中必须同时满足厂牌与插槽，否则宁判"未匹配"
    const hits = token
      ? bcCpuHay.filter(
          (b) =>
            containsToken(b.hay, token) &&
            alnum(b.record.socket) === alnum(c.socket) &&
            alnum(rec(b.record.metadata).manufacturer) === alnum(c.brand),
        )
      : [];
    if (hits.length === 0) {
      identityUnmatched.push({ id, name, category: "cpu", key: token, model: c.model });
      continue;
    }
    const b = hits[0].record;
    const spec = rec(b.specifications);
    const clocks = rec(rec(b.clocks).performance);
    const num = (value: unknown): value is number => typeof value === "number";
    // BuildCores 的 ppt=0 表示"没数据"（Intel 10–14 代、65W AMD 多数如此），不是不一致
    if (num(spec.tdp) && spec.tdp > 0 && num(c.tdp) && spec.tdp !== c.tdp) pushMismatch(id, name, "tdp", c.tdp, spec.tdp);
    if (num(spec.ppt) && spec.ppt > 0 && num(c.ptp_max) && spec.ppt !== c.ptp_max) {
      pushMismatch(id, name, "ptp_max", c.ptp_max, spec.ppt);
    }
    if (num(clocks.base) && num(c.base_ghz) && !nearNumber(clocks.base, c.base_ghz, 0.05)) {
      pushMismatch(id, name, "base_ghz", c.base_ghz, clocks.base);
    }
    if (num(clocks.boost) && num(c.boost_ghz) && !nearNumber(clocks.boost, c.boost_ghz, 0.1)) {
      pushMismatch(id, name, "boost_ghz", c.boost_ghz, clocks.boost);
    }
    const l3 = rec(b.cache).l3;
    if (num(l3) && num(c.l3_mb) && l3 !== c.l3_mb) pushMismatch(id, name, "l3_mb", c.l3_mb, l3);
    const threads = rec(b.cores).threads;
    if (num(threads) && num(c.threads) && threads !== c.threads) pushMismatch(id, name, "threads", c.threads, threads);
  }

  // ---------- GPU：身份 + 字段 ----------
  const gpuIndex = new Map<string, { tdp: number[]; memory: Set<number> }>();
  for (const g of bcGpu) {
    const chip = stripVendor(g.chipset);
    const keys = new Set([alnum(chip), alnum(`${chip} ${g.memory ?? ""}gb`)]);
    for (const key of keys) {
      const entry = gpuIndex.get(key) ?? { tdp: [], memory: new Set<number>() };
      if (num2(g.tdp)) entry.tdp.push(g.tdp);
      if (num2(g.memory)) entry.memory.add(g.memory);
      gpuIndex.set(key, entry);
    }
  }
  function num2(value: unknown): value is number {
    return typeof value === "number";
  }
  for (const g of hw.gpu) {
    const id = String(g.id ?? "");
    const name = String(g.name_cn ?? "");
    const chip = stripVendor(g.model);
    let entry = gpuIndex.get(alnum(chip));
    if (!entry) {
      const vramMatch = chip.match(/^(.*?)[\s-]*(\d+)\s*(?:g|gb)$/i);
      if (vramMatch) entry = gpuIndex.get(alnum(`${vramMatch[1]} ${vramMatch[2]}gb`));
    }
    const brand = String(g.brand ?? "");
    if (!entry) {
      identityUnmatched.push({ id, name, category: "gpu", key: alnum(chip), brand });
      continue;
    }
    const tdp = g.tgp_w;
    if (num2(tdp) && entry.tdp.length > 0 && (tdp < Math.min(...entry.tdp) || tdp > Math.max(...entry.tdp))) {
      pushMismatch(id, name, "tgp_w", tdp, `${Math.min(...entry.tdp)}–${Math.max(...entry.tdp)}（BuildCores 各板卡范围）`);
    }
    const vram = g.vram_gb;
    if (num2(vram) && entry.memory.size > 0 && !entry.memory.has(vram)) {
      pushMismatch(id, name, "vram_gb", vram, [...entry.memory].join("/"));
    }
  }

  const report = {
    generatedAt: new Date().toISOString(),
    sources: { hwagent: HW_DIR, buildcores: BC_DIR },
    counts: {
      hwagent: { cpu: hw.cpu.length, gpu: hw.gpu.length, motherboard: hw.motherboard.length },
      identityUnmatched: identityUnmatched.length,
      fieldMismatches: fieldMismatches.length,
      enumViolations: enumViolations.length,
    },
    identityUnmatched,
    fieldMismatches,
    enumViolations,
  };
  mkdirSync("data/report", { recursive: true });
  writeFileSync(OUT, JSON.stringify(report, null, 1), "utf8");

  console.log(`hw-agent：CPU ${hw.cpu.length} / GPU ${hw.gpu.length} / 主板 ${hw.motherboard.length}（已排除隔离条目、已套用字段更正）`);
  console.log(`BuildCores：CPU ${bcCpu.length} / GPU ${bcGpu.length} / 主板 ${bcMobo.length}`);
  console.log(`\n[枚举违规] ${enumViolations.length} 条`);
  for (const item of enumViolations) console.log(`  - ${item.id}（${item.name}）${item.kind}=${item.value}`);
  console.log(`\n[字段不一致] ${fieldMismatches.length} 条`);
  for (const item of fieldMismatches) console.log(`  - ${item.id}（${item.name}）${item.field}：hw-agent=${item.hwagent} / BuildCores=${item.buildcores}`);
  console.log(`\n[身份未匹配] ${identityUnmatched.length} 条`);
  const byCat = new Map<string, number>();
  for (const item of identityUnmatched) byCat.set(String(item.category), (byCat.get(String(item.category)) ?? 0) + 1);
  console.log(`  按类别：${[...byCat.entries()].map(([k, v]) => `${k}=${v}`).join("  ")}`);
  const suspicious = identityUnmatched.filter((item) => item.category !== "motherboard" || item.brandPresentInBuildcores === true);
  console.log(`  其中可疑度较高（非主板，或主板品牌在 BuildCores 有收录却找不到型号）：${suspicious.length} 条`);
  for (const item of suspicious) console.log(`  - ${item.id}（${item.name}）key=${item.key}`);
  console.log(`\n报告：${OUT}`);
}

main();
