import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import {
  addReviewEvidence,
  addReviewSource,
  computeProductFieldStatuses,
  publishProduct,
} from "../src/application/catalog-review/service";
import { closeDatabase, ensureDatabase } from "../src/infra/db/client";
import { getCatalogSnapshot } from "../src/infra/db/repositories/catalog-repository";
import { listFieldEvidence, listProductSources } from "../src/infra/db/repositories/evidence-repository";
import { parseMsiNuxtBoard } from "../src/infra/catalog-import/cn/msi-nuxt";
import { loadHwagentReview } from "../src/infra/catalog-import/hwagent/review";
import type { SpecRecord } from "../src/domain/build/specs";

/**
 * 微星官网（msi.cn）一手证据 × hw-agent 微星主板：比对 / 更正线索 / 补 S1 证据。
 *
 * hw-agent 数据集没有逐条出处，槽位数这类字段两份第三方源（BuildCores）还会各错各的，
 * 只有厂商官网能裁决。本脚本按 hw-agent 里的微星主板逐块打开 msi.cn 规格页：
 *   1. 解析新模板（src/infra/catalog-import/cn/msi-nuxt.ts）拿到带原文的决策字段；
 *   2. 身份核对：官网 Product Name 必须与数据集 name_en 一致（白名单等价名除外），对不上不写任何东西；
 *   3. 与数据集有效值（data/catalog/hwagent.json，已套复核裁定）逐字段比对；
 *   4. --emit-corrections：不一致的字段输出成复核裁定草稿（给人看、给人改，不自动生效）；
 *   5. --write：数据集与官网全部一致的板子，才经正式审核链路写 S1 证据并发布。
 *      有不一致的板子跳过——必须先把裁定写进 hwagent-review.json 并重导，否则下次重导会把
 *      官网值冲回数据集值，证据链与规格各行其是。
 *
 * 纪律：Agent 只录证据、不盖章（证据保持 unreviewed → 字段 supported，verified 留给人工）。
 *
 * 用法：
 *   npx tsx scripts/verify-msi-official.ts [--cache-dir <dir>] [--chipsets B850,X870]   # dry-run（默认）
 *   npx tsx scripts/verify-msi-official.ts --emit-corrections                            # 输出裁定草稿 JSON
 *   npx tsx scripts/verify-msi-official.ts --write [--cache-dir <dir>]                  # 备份 + 写证据 + 发布
 *
 * 报告：data/report/msi-official.json
 */

const RAW_PATH = "data/catalog/hwagent/mobo_full.json";
const EFFECTIVE_PATH = "data/catalog/hwagent.json";
const REPORT_PATH = "data/report/msi-official.json";
const PROPOSED_PATH = "data/report/msi-corrections.proposed.json";
const BASE_URL = "https://www.msi.cn/Motherboard";
const SITEMAP_URL = "https://www.msi.cn/sitemap-products-001.xml";
const REVIEWER = "ai:msi-official-2026-12-18";
const ADAPTER_VERSION = "msi-cn-nuxt-v1";
const USER_AGENT = "RigMateCatalogBot/1.0 (+https://github.com/XyYpower/RigMate)";
const REQUEST_GAP_MS = 1300;

/** 参与比对的字段；顺序即报告顺序 */
const FIELDS = ["socket", "chipset", "ramType", "formFactor", "ramSlots", "m2Slots", "sataPorts", "pcieX16Slots"] as const;
type Field = (typeof FIELDS)[number];

/** 数据集原始字段名（复核裁定 exact 写法用） */
const RAW_FIELD: Record<Field, string> = {
  socket: "socket",
  chipset: "chipset",
  ramType: "ddr",
  formFactor: "formfactor",
  ramSlots: "dimm_slots",
  m2Slots: "m2_slots",
  sataPorts: "sata_ports",
  pcieX16Slots: "pcie_slots",
};

/**
 * 数据集 name_en 拼不出官网 slug 时的人工候选（逐个试到身份对上为止）。
 * 每条都要写明为什么要人管。
 */
const SLUG_HINTS: Record<string, string[]> = {
  "mb-msi-b650m-p": ["PRO-B650M-P"],
};

/**
 * 官网产品名与数据集 name_en 不同、但经人工确认是同一 SKU 的白名单。
 * 不在表里的名字差异一律按"身份不明"处理——宁可少补一块板，不给出错证据。
 */
const EQUIVALENT_NAMES: Record<string, { official: string; note: string }> = {
  // 数据集用 "D4 / D5" 记内存版本，官网 DDR4 版写作 "DDR4"、DDR5 版不写后缀
  "mb-msi-pro-h610m-e-d4": { official: "PRO H610M-E DDR4", note: "D4 即 DDR4 版；msi.cn 另有 PRO H610M-E（DDR5）独立页面" },
  "mb-msi-pro-b760m-e-d4": { official: "PRO B760M-E DDR4", note: "D4 即 DDR4 版；msi.cn 另有 PRO B760M-E（DDR5）独立页面" },
  "mb-msi-pro-z690-p-ddr4": { official: "PRO Z690-P DDR4", note: "数据集 name_en 写作 PRO Z690-P D4，官网型号名带 DDR4" },
  "mb-msi-pro-z790-p-ddr5": { official: "PRO Z790-P", note: "数据集 name_en 写作 PRO Z790-P D5；官网 DDR5 版不带后缀，DDR4 版是独立页面 PRO-Z790-P-DDR4" },
  "mb-msi-pro-z790m-p-ddr5": { official: "PRO Z790M-P", note: "同上：D5 = 官网不带后缀的 DDR5 版" },
  "mb-msi-pro-b760m-a-wifi-ddr5": {
    official: "PRO B760M-A WIFI",
    note: "数据集 name_en 写作 PRO B760M-A WIFI DDR5；官网 DDR5 版不带后缀，DDR4 版是独立页面 PRO-B760M-A-WIFI-DDR4-II",
  },
  "mb-msi-b650m-p": { official: "PRO B650M-P", note: "微星 B650M-P 只有 PRO B650M-P 一个型号（msi.cn sitemap 无其它 B650M-P），数据集省略了 PRO 前缀" },
};

type RawBoard = { id: string; name_en?: string; name_cn?: string } & Record<string, unknown>;
type EffectiveEntry = { id: string; spec: SpecRecord };
type Identity = "exact" | "equivalent" | "differs" | "variant" | "no_rows" | "not_listed" | "unreachable";
/** 多个候选 slug 都没对上时，报告保留信息量最大的那次结果 */
const IDENTITY_RANK: Record<Identity, number> = {
  exact: 5,
  equivalent: 5,
  variant: 4,
  differs: 3,
  no_rows: 2,
  not_listed: 1,
  unreachable: 0,
};

type BoardReport = {
  sourceId: string;
  productId: string;
  nameEn: string;
  chipset: string | null;
  triedSlugs: string[];
  slug: string | null;
  url: string | null;
  httpStatus: number | null;
  identity: Identity;
  officialName: string | null;
  officialNote: string | null;
  capturedAt: string | null;
  contentHash: string | null;
  unparsed: Array<{ field: string; reason: string }>;
  fields: Array<{ field: Field; dataset: unknown; official: unknown; agree: boolean | null; excerpt: string | null }>;
  write: string | null;
};

const nameKey = (value: string): string =>
  value
    .toUpperCase()
    .replace(/WI-FI/g, "WIFI")
    .replace(/[^A-Z0-9]/g, "");

const slugOf = (nameEn: string): string => nameEn.trim().toUpperCase().replace(/\s+/g, "-");

const sameValue = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

const fmt = (value: unknown): string => (value === undefined || value === null ? "—" : String(value));

function argValue(flag: string): string | undefined {
  const index = process.argv.indexOf(flag);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function loadRawBoards(): RawBoard[] {
  return (JSON.parse(readFileSync(RAW_PATH, "utf8")) as { mobos: RawBoard[] }).mobos;
}

/** 数据集有效值 = 导入审计产物（已套复核裁定）；新克隆里没有，要先跑一次导入（dry-run 即可生成） */
function loadEffective(): Map<string, SpecRecord> {
  if (!existsSync(EFFECTIVE_PATH)) {
    throw new Error(`缺少 ${EFFECTIVE_PATH}：先运行 npm run catalog:import-hw（dry-run 即可生成审计产物）`);
  }
  return new Map(
    (JSON.parse(readFileSync(EFFECTIVE_PATH, "utf8")) as { entries: EffectiveEntry[] }).entries.map((entry) => [
      entry.id,
      entry.spec,
    ]),
  );
}

type Page = { status: number; html: string | null; capturedAt: string | null; contentHash: string | null };

async function fetchHtml(url: string): Promise<{ status: number; html: string | null }> {
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30_000);
    try {
      const response = await fetch(url, {
        signal: controller.signal,
        headers: {
          "user-agent": USER_AGENT,
          accept: "text/html,application/xhtml+xml",
          "accept-language": "zh-CN,zh;q=0.9",
        },
      });
      return { status: response.status, html: response.ok ? await response.text() : null };
    } catch {
      // 官网偶发超时/限流是常态，退避后再试
    } finally {
      clearTimeout(timer);
    }
    await sleep(REQUEST_GAP_MS * attempt * 2);
  }
  return { status: 0, html: null };
}

class PageCache {
  constructor(private readonly dir: string | null) {}

  private fileOf(url: string): string {
    return join(this.dir!, createHash("sha256").update(url).digest("hex").slice(0, 16) + ".html");
  }

  /** 缓存文件的 mtime 就是抓取时间（证据的 capturedAt 取它） */
  async load(url: string): Promise<Page> {
    if (this.dir) {
      const file = this.fileOf(url);
      if (existsSync(file)) {
        const html = readFileSync(file, "utf8");
        return {
          status: 200,
          html,
          capturedAt: statSync(file).mtime.toISOString(),
          contentHash: createHash("sha256").update(html, "utf8").digest("hex"),
        };
      }
    }
    const result = await fetchHtml(url);
    let capturedAt: string | null = null;
    if (result.html) {
      if (this.dir) {
        mkdirSync(this.dir, { recursive: true });
        writeFileSync(this.fileOf(url), result.html, "utf8");
        capturedAt = statSync(this.fileOf(url)).mtime.toISOString();
      }
      await sleep(REQUEST_GAP_MS);
    }
    return {
      ...result,
      capturedAt: capturedAt ?? new Date().toISOString(),
      contentHash: result.html ? createHash("sha256").update(result.html, "utf8").digest("hex") : null,
    };
  }
}

/** msi.cn 产品 sitemap 里的主板 slug：哪些型号在中文站存在，以它为准，不靠猜 URL */
async function loadListedSlugs(): Promise<Set<string>> {
  const response = await fetch(SITEMAP_URL, {
    headers: { "user-agent": USER_AGENT, accept: "application/xml,text/xml" },
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) throw new Error(`msi.cn sitemap 拉取失败：HTTP ${response.status}`);
  const xml = await response.text();
  const prefix = new URL(BASE_URL).pathname + "/";
  const slugs = new Set<string>();
  for (const match of xml.matchAll(/<loc>([^<]+)<\/loc>/g)) {
    let pathname = "";
    try {
      pathname = new URL(match[1]!.trim()).pathname;
    } catch {
      continue;
    }
    if (!pathname.startsWith(prefix)) continue;
    const slug = pathname.slice(prefix.length).replace(/\/+$/, "");
    if (slug !== "") slugs.add(slug.toUpperCase());
  }
  if (slugs.size === 0) throw new Error("msi.cn sitemap 里没有主板条目，疑似结构变化");
  return slugs;
}

/**
 * 候选 slug，按可信度排序：人工候选 → name_en 直拼 → DDR 版本写法差异。
 * 调用方把 sitemap 里存在的排在前面，再逐个抓页面核对身份。
 */
function slugCandidates(board: RawBoard): string[] {
  const base = slugOf(board.name_en ?? "");
  const ddr = String(board.ddr ?? "").toUpperCase();
  const out: string[] = [];
  const push = (slug: string) => {
    if (slug !== "" && !out.includes(slug)) out.push(slug);
  };
  for (const hint of SLUG_HINTS[board.id] ?? []) push(hint);
  push(base);
  // 数据集用 "D4 / DDR4 / D5 / DDR5" 记内存版本：官网 DDR4 版带 "-DDR4" 后缀，DDR5 版不带后缀
  push(base.replace(/-D4$/, "-DDR4"));
  push(base.replace(/-(D5|DDR5)$/, ""));
  // 数据集规格是 DDR4 而型号名没带版本：官网同名页多半是 DDR5 版，再试带 "-DDR4" 的
  if (ddr === "DDR4" && !/DDR4/.test(base)) push(base + "-DDR4");
  return out;
}

async function collect(
  cache: PageCache,
  chipsetFilter: Set<string> | null,
  listed: Set<string>,
): Promise<BoardReport[]> {
  const effective = loadEffective();
  const quarantined = new Set(loadHwagentReview().quarantineIds);

  const reports: BoardReport[] = [];
  for (const board of loadRawBoards()) {
    if (!board.id.startsWith("mb-msi-") || quarantined.has(board.id)) continue;
    const productId = "hw-" + board.id;
    const dataset = effective.get(productId);
    const nameEn = board.name_en ?? "";
    const chipset = typeof board.chipset === "string" ? board.chipset : null;
    if (chipsetFilter && chipset && !chipsetFilter.has(chipset)) continue;

    const report: BoardReport = {
      sourceId: board.id,
      productId,
      nameEn,
      chipset,
      triedSlugs: [],
      slug: null,
      url: null,
      httpStatus: null,
      identity: "unreachable",
      officialName: null,
      officialNote: null,
      capturedAt: null,
      contentHash: null,
      unparsed: [],
      fields: [],
      write: null,
    };
    reports.push(report);
    if (!dataset) {
      report.write = "数据集有效值里找不到（已隔离或未导入），跳过";
      continue;
    }

    // sitemap 收录的优先；没收录的也试一次——sitemap 不含已停产的老型号（B450 实测仍有完整规格页）
    const candidates = slugCandidates(board);
    const slugs = [
      ...candidates.filter((slug) => listed.has(slug.toUpperCase())),
      ...candidates.filter((slug) => !listed.has(slug.toUpperCase())),
    ];
    if (slugs.length === 0) {
      report.identity = "not_listed";
      continue;
    }
    for (const slug of slugs) {
      report.triedSlugs.push(slug);
      const url = `${BASE_URL}/${slug}/Specification`;
      const page = await cache.load(url);
      let outcome: Identity = "unreachable";
      let note: string | null = null;
      const parsed = page.html ? parseMsiNuxtBoard(page.html) : null;
      if (page.html && !parsed) {
        // 200 但没有规格行：空壳页（型号未在中文站发布规格）
        outcome = listed.has(slug.toUpperCase()) ? "no_rows" : "not_listed";
      }
      if (parsed) {
        const expectedKey = nameKey(nameEn);
        const officialKey = nameKey(parsed.productName ?? "");
        const equivalent = EQUIVALENT_NAMES[board.id];
        if (officialKey === expectedKey) outcome = "exact";
        else if (equivalent && nameKey(equivalent.official) === officialKey) {
          outcome = "equivalent";
          note = equivalent.note;
        } else outcome = "differs";
        // 名字对上了但内存代次不同：打开的多半是同一家族的另一个版本（DDR4 / DDR5 各一页），
        // 这不是"数据集写错"，不能拿它当更正依据
        if (
          (outcome === "exact" || outcome === "equivalent") &&
          parsed.spec.ramType &&
          dataset.ramType &&
          parsed.spec.ramType !== dataset.ramType
        ) {
          outcome = "variant";
          note = `官网 ${parsed.spec.ramType} / 数据集 ${dataset.ramType}，疑似另一内存版本`;
        }
      }

      if (outcome === "exact" || outcome === "equivalent") {
        Object.assign(report, {
          identity: outcome,
          url,
          slug,
          httpStatus: page.status,
          capturedAt: page.capturedAt,
          contentHash: page.contentHash,
          unparsed: parsed!.unparsed,
          officialName: parsed!.productName,
          officialNote: note,
        });
        const excerpts = new Map(parsed!.evidence.map((item) => [item.fieldPath.replace(/^spec\./, ""), item.excerpt]));
        report.fields = FIELDS.map((field) => {
          const official = parsed!.spec[field];
          const datasetValue = dataset[field];
          return {
            field,
            dataset: datasetValue ?? null,
            official: official ?? null,
            // 官网没给的字段不参与比对（null = 无结论，不是"一致"）
            agree: official === undefined ? null : sameValue(datasetValue, official),
            excerpt: excerpts.get(field) ?? null,
          };
        });
        break;
      }
      // 没对上就试下一个候选；报告保留信息量最大的那次结果，别让空壳页盖掉"身份不符"
      if (IDENTITY_RANK[outcome] > IDENTITY_RANK[report.identity]) {
        Object.assign(report, {
          identity: outcome,
          url: page.html ? url : null,
          slug: page.html ? slug : null,
          httpStatus: page.status,
          capturedAt: page.html ? page.capturedAt : null,
          contentHash: page.html ? page.contentHash : null,
          unparsed: parsed?.unparsed ?? [],
          officialName: parsed?.productName ?? null,
          officialNote: note,
        });
      }
    }
  }
  return reports;
}

function writeEvidence(reports: BoardReport[]): string {
  // 写库前备份（AGENTS.md 硬规矩）：VACUUM INTO 得到一致快照，WAL 里的内容也在
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backupPath = `data/backups/rigmate-${stamp}.db`;
  mkdirSync("data/backups", { recursive: true });
  const source = new Database(process.env.RIGMATE_DB_PATH ?? "./data/rigmate.db", { readonly: true });
  source.prepare("VACUUM INTO ?").run(backupPath);
  source.close();

  ensureDatabase();
  try {
    for (const report of reports) {
      if (report.identity !== "exact" && report.identity !== "equivalent") continue;
      if (!report.url || !report.capturedAt || !report.contentHash) continue;
      const snapshot = getCatalogSnapshot(report.productId);
      if (!snapshot || snapshot.mergedInto) {
        report.write = "库内不存在或已合并，跳过";
        continue;
      }
      const usable = report.fields.filter((item) => item.official !== null && item.excerpt !== null);
      // 数据集（hwagent.json）必须已与官网一致：否则下次重导会把官网值冲回去，证据链与规格各行其是。
      // 库内规格也要一致——数据集改了却没重导的情况在这里挡住。
      const stale = [
        ...new Set([
          ...usable.filter((item) => item.agree === false).map((item) => item.field),
          ...usable.filter((item) => !sameValue(snapshot.spec[item.field], item.official)).map((item) => item.field),
        ]),
      ];
      if (stale.length > 0) {
        report.write = `跳过：${stale.join("/")} 与官网不一致，先更新复核裁定并重导`;
        continue;
      }
      const covered = new Set(listFieldEvidence(report.productId).map((row) => row.fieldPath));

      let sourceRow = listProductSources(report.productId).find((row) => row.sourceUrl === report.url);
      if (!sourceRow) {
        sourceRow = addReviewSource({
          canonicalProductId: report.productId,
          sourceType: "manufacturer",
          tier: "S1",
          sourceUrl: report.url,
          sourceTitle: `微星官网规格页：${report.officialName}`,
          sourceVersion: ADAPTER_VERSION,
          contentHash: report.contentHash,
          capturedAt: report.capturedAt,
          reviewer: REVIEWER,
        });
      }
      let added = 0;
      for (const item of usable) {
        const fieldPath = `spec.${item.field}`;
        if (covered.has(fieldPath)) continue;
        addReviewEvidence({
          canonicalProductId: report.productId,
          fieldPath,
          sourceId: sourceRow.id,
          value: item.official,
          excerpt: item.excerpt!,
          identityMatch: "fields_matched",
          confidence: "high",
          reviewer: REVIEWER,
        });
        covered.add(fieldPath);
        added += 1;
      }

      const recomputed = computeProductFieldStatuses(report.productId);
      if (recomputed.productStatus !== "supported" && recomputed.productStatus !== "verified") {
        report.write = `已录证据 ${added} 条；不发布（重算为 ${recomputed.productStatus}，保持库内 ${snapshot.qualityStatus}）`;
        continue;
      }
      if (snapshot.qualityStatus === "supported" || snapshot.qualityStatus === "verified") {
        report.write = `已录证据 ${added} 条；状态已是 ${snapshot.qualityStatus}，跳过发布`;
        continue;
      }
      publishProduct({
        canonicalProductId: report.productId,
        reviewer: REVIEWER,
        note: "微星官网一手证据补链（msi.cn 新模板，待人工复核）",
      });
      report.write = `已录证据 ${added} 条；发布 → ${recomputed.productStatus}`;
    }
  } finally {
    closeDatabase();
  }
  return backupPath;
}

async function main(): Promise<void> {
  const write = process.argv.includes("--write");
  const emit = process.argv.includes("--emit-corrections");
  // 默认缓存到系统临时目录：反复核对解析规则时不重复打官网
  const cache = new PageCache(argValue("--cache-dir") ?? join(tmpdir(), "rigmate-msi-cache"));
  const chipsetArg = argValue("--chipsets");
  const chipsetFilter = chipsetArg ? new Set(chipsetArg.split(",").map((item) => item.trim().toUpperCase())) : null;

  const listed = await loadListedSlugs();
  const reports = await collect(cache, chipsetFilter, listed);
  const backupPath = write ? writeEvidence(reports) : null;

  for (const report of reports) {
    const disagreed = report.fields.filter((item) => item.agree === false);
    const missing = report.unparsed.map((item) => item.field);
    const tag =
      report.identity === "differs"
        ? `身份不符（官网：${report.officialName ?? "—"}）`
        : report.identity === "variant"
          ? `另一内存版本（官网：${report.officialName ?? "—"}）`
          : report.identity === "not_listed"
            ? "中文站无此型号（sitemap 未收录，页面为空壳）"
            : report.identity === "no_rows"
              ? "空壳页（sitemap 有、无规格行）"
              : report.identity === "unreachable"
                ? `打不开（HTTP ${report.httpStatus ?? "超时"}）`
                : `${report.identity}${report.officialNote ? "（白名单等价名）" : ""}`;
    const detail =
      report.fields.length === 0
        ? ""
        : disagreed.length > 0
          ? "不一致: " +
            disagreed.map((item) => `${item.field} 数据集=${fmt(item.dataset)} 官网=${fmt(item.official)}`).join("; ")
          : `一致 ${report.fields.filter((item) => item.agree === true).length}/${report.fields.length}`;
    console.log(
      [
        (report.chipset ?? "?").padEnd(6),
        report.nameEn.padEnd(34),
        `[${tag}]`,
        detail,
        missing.length > 0 ? `官网未解析: ${missing.join("/")}` : "",
        report.write ?? "",
      ]
        .filter(Boolean)
        .join("  "),
    );
  }

  const summary = {
    boards: reports.length,
    exact: reports.filter((item) => item.identity === "exact").length,
    equivalent: reports.filter((item) => item.identity === "equivalent").length,
    differs: reports.filter((item) => item.identity === "differs").length,
    variant: reports.filter((item) => item.identity === "variant").length,
    notListed: reports.filter((item) => item.identity === "not_listed").length,
    noRows: reports.filter((item) => item.identity === "no_rows").length,
    unreachable: reports.filter((item) => item.identity === "unreachable").length,
    fieldsCompared: reports.reduce((sum, item) => sum + item.fields.filter((field) => field.agree !== null).length, 0),
    fieldsAgree: reports.reduce((sum, item) => sum + item.fields.filter((field) => field.agree === true).length, 0),
    fieldsDisagree: reports.reduce((sum, item) => sum + item.fields.filter((field) => field.agree === false).length, 0),
  };
  console.log("\n汇总：" + JSON.stringify(summary) + (backupPath ? `\n写库前备份：${backupPath}` : ""));

  mkdirSync("data/report", { recursive: true });
  writeFileSync(
    REPORT_PATH,
    JSON.stringify({ generatedAt: new Date().toISOString(), adapter: ADAPTER_VERSION, summary, boards: reports }, null, 2),
    "utf8",
  );
  console.log(`报告：${REPORT_PATH}`);

  if (emit) {
    const raw = new Map(loadRawBoards().map((board) => [board.id, board]));
    // pcie_slots 在数据集里是自由文本（"2× PCIe 5.0 x16 + 1× PCIe 4.0 x4"），exact 表达不了槽数，
    // 草稿直接给映射后字段（override）；其余字段按原始字段（exact）给
    const proposed = reports.flatMap((report) => {
      const { url, capturedAt } = report;
      if (!url || !capturedAt) return [];
      return report.fields
        .filter((item) => item.agree === false)
        .map((item) => ({
          kind: item.field === "pcieX16Slots" ? ("override" as const) : ("exact" as const),
          sourceId: report.sourceId,
          field: item.field === "pcieX16Slots" ? "pcieX16Slots" : RAW_FIELD[item.field],
          from:
            item.field === "pcieX16Slots"
              ? item.dataset
              : (raw.get(report.sourceId)![RAW_FIELD[item.field]] ?? null),
          value: item.official,
          url,
          quote: item.excerpt ?? "",
          capturedAt: capturedAt.slice(0, 10),
          note: `${report.nameEn}：${item.field} 数据集 ${fmt(item.dataset)} → 官网 ${fmt(item.official)}`,
        }));
    });
    writeFileSync(PROPOSED_PATH, JSON.stringify(proposed, null, 2), "utf8");
    console.log(`裁定草稿（未生效，需人工并入 hwagent-review.json）：${PROPOSED_PATH}（${proposed.length} 条）`);
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
