import type { BuildItemCategory } from "@/domain/build/types";
import { matchTier12Brand } from "@/domain/catalog/brands";
import { isSaneCategoryPrice, trimmedMedianCents } from "@/domain/price/cleaning";

/**
 * 中关村在线（detail.zol.com.cn）公开产品列表行情解析、低频礼貌采集与严格 SKU 匹配器。
 *
 * 合规与数据纪律：
 * - 只访问 robots.txt 允许的公开分类列表分页（/{slug}/ 与 /{slug}/{page}.html）；
 * - 礼貌限速（默认每页间隔 500ms），不重试 403/429/CAPTCHA，不做任何反爬绕过；
 * - 仅提取单个 SKU 的整数价格（price-type）；系列区间价（如 359-1799）、暂无报价、停产一律丢弃；
 * - 严格变体守卫：绝不跨 Ti/SUPER/XT/XTX/GRE/X3D/K/KF/F、DDR4/DDR5、容量、瓦数、认证等级、
 *   主板后缀（PLUS vs E）、冷排尺寸、水冷/风冷型号、机箱子型号模糊匹配；
 * - 有歧义（最高分并列且不同型号）时宁可跳过也不猜。
 */

export const ZOL_BASE_URL = "https://detail.zol.com.cn";

export const ZOL_CATEGORY_SLUGS: Record<BuildItemCategory, string> = {
  cpu: "cpu",
  motherboard: "motherboard",
  gpu: "vga",
  ram: "memory",
  storage: "solid_state_drive",
  psu: "power",
  cooler: "cooling_product",
  case: "case",
};

export type ZolRawQuote = {
  zolProductId: string;
  category: BuildItemCategory;
  rawName: string;
  priceCents: number;
  evidenceUrl: string;
};

export type CatalogMatchEntry = {
  id: string;
  category: BuildItemCategory;
  name: string;
  nameZh?: string | null;
  manufacturer?: string | null;
  spec: Record<string, unknown>;
};

export type ZolSkuMatch = {
  quote: ZolRawQuote;
  entry: CatalogMatchEntry;
  score: number;
  matchKey: string;
};

export type AggregatedMarketQuote = {
  canonicalProductId: string;
  category: BuildItemCategory;
  productName: string;
  medianPriceCents: number;
  sampleCount: number;
  representativeUrl: string;
  rawNames: string[];
};

const NON_RETAIL_STATUS_RE = /暂无报价|即将上市|概念产品|已停产|停产|预售定金|订金/;
const BUNDLE_NAME_RE = /套装|板\s*u|cpu\s*\+\s*主板|主板\s*\+\s*cpu|整机|组装机|主机|拆机|二手|工包/i;
const REFERENCE_GPU_RE = /\bFE\b|公版|Founders\s*Edition|参考规格/i;
const TRAY_CPU_RE = /散片|\btray\b|无散热器|拆机/i;

const HTML_ENTITIES: Record<string, string> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
  "&nbsp;": " ",
};

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&(amp|lt|gt|quot|nbsp);|&#39;/gi, (m) => HTML_ENTITIES[m.toLowerCase()] ?? m)
    .replace(/&#(\d+);/g, (_, code: string) => {
      const n = Number(code);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : "";
    })
    .replace(/\s+/g, " ")
    .trim();
}

/** 解析单个 ZOL 分类列表页 HTML，返回通过品类合理区间校验的单 SKU 报价 */
export function parseZolQuotePage(html: string, category: BuildItemCategory): ZolRawQuote[] {
  const results: ZolRawQuote[] = [];
  const liRegex = /<li[^>]*data-follow-id="p(\d+)"[\s\S]*?<\/li>/gi;
  let match: RegExpExecArray | null;
  while ((match = liRegex.exec(html)) !== null) {
    const zolProductId = `p${match[1]!}`;
    const block = match[0];

    if (NON_RETAIL_STATUS_RE.test(block)) continue;

    const priceMatch = block.match(/class="[^"]*\bprice-type\b[^"]*"[^>]*>\s*([^<]+?)\s*</i);
    if (!priceMatch) continue;
    const rawPriceText = priceMatch[1]!.replace(/[,，\s￥¥元起]/g, "").trim();
    if (!/^\d+$/.test(rawPriceText)) continue;
    const afterPriceIdx = (priceMatch.index ?? 0) + priceMatch[0].length - 1;
    const priceTail = block.slice(afterPriceIdx, afterPriceIdx + 32);
    if (/^<\/[^>]+>\s*[-~～至]\s*[￥¥]?\s*\d+/.test(priceTail)) continue;

    const yuan = Number(rawPriceText);
    const priceCents = Math.round(yuan * 100);
    if (!isSaneCategoryPrice(category, priceCents)) continue;

    const linkMatch = block.match(/<h3[^>]*>\s*<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>\s*<\/h3>/i);
    if (!linkMatch) continue;
    const href = linkMatch[1]!.trim();
    const evidenceUrl = href.startsWith("http")
      ? href
      : `${ZOL_BASE_URL}${href.startsWith("/") ? "" : "/"}${href}`;

    const cleanInner = linkMatch[2]!
      .replace(/<span[\s\S]*?<\/span>/gi, " ")
      .replace(/<[^>]+>/g, " ");
    const rawName = decodeHtmlEntities(cleanInner);
    if (!rawName || BUNDLE_NAME_RE.test(rawName)) continue;

    results.push({ zolProductId, category, rawName, priceCents, evidenceUrl });
  }
  return results;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export type ZolCatalogListItem = {
  zolProductId: string;
  category: BuildItemCategory;
  rawName: string;
  /** 列表页参考价（仅用于日志对比，绝不作为真实成交价入库） */
  refPriceCents: number | null;
  evidenceUrl: string;
};

/** 解析 ZOL 分类列表页上的全部产品条目（含无单价或区间价条目），用于进一步抓取 price.shtml 商家报价 */
export function parseZolCatalogList(html: string, category: BuildItemCategory): ZolCatalogListItem[] {
  const results: ZolCatalogListItem[] = [];
  const liRegex = /<li[^>]*data-follow-id="p(\d+)"[\s\S]*?<\/li>/gi;
  let match: RegExpExecArray | null;
  while ((match = liRegex.exec(html)) !== null) {
    const zolProductId = `p${match[1]!}`;
    const block = match[0];
    if (/概念产品|已停产|停产/.test(block)) continue;

    const linkMatch = block.match(/<h3[^>]*>\s*<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>\s*<\/h3>/i);
    if (!linkMatch) continue;
    const href = linkMatch[1]!.trim();
    const evidenceUrl = href.startsWith("http")
      ? href
      : `${ZOL_BASE_URL}${href.startsWith("/") ? "" : "/"}${href}`;

    const cleanInner = linkMatch[2]!
      .replace(/<span[\s\S]*?<\/span>/gi, " ")
      .replace(/<[^>]+>/g, " ");
    const rawName = decodeHtmlEntities(cleanInner);
    if (!rawName || BUNDLE_NAME_RE.test(rawName)) continue;

    let refPriceCents: number | null = null;
    const priceMatch = block.match(/class="[^"]*\bprice-type\b[^"]*"[^>]*>\s*([^<]+?)\s*</i);
    if (priceMatch) {
      const rawPriceText = priceMatch[1]!.replace(/[,，\s￥¥元起]/g, "").trim();
      const afterPriceIdx = (priceMatch.index ?? 0) + priceMatch[0].length - 1;
      const priceTail = block.slice(afterPriceIdx, afterPriceIdx + 32);
      if (/^\d+$/.test(rawPriceText) && !/^<\/[^>]+>\s*[-~～至]\s*[￥¥]?\s*\d+/.test(priceTail)) {
        const cents = Math.round(Number(rawPriceText) * 100);
        if (isSaneCategoryPrice(category, cents)) refPriceCents = cents;
      }
    }

    results.push({ zolProductId, category, rawName, refPriceCents, evidenceUrl });
  }
  return results;
}

/** 构造 ZOL 产品商家报价页 URL（如 p2113342 → https://detail.zol.com.cn/2114/2113342/price.shtml） */
export function zolPricePageUrl(zolProductId: string, regionCode?: number): string | null {
  const numStr = zolProductId.replace(/^p/i, "").trim();
  if (!/^\d+$/.test(numStr)) return null;
  const num = Number(numStr);
  if (!Number.isSafeInteger(num) || num <= 0) return null;
  const bucket = Math.floor(num / 1000) + 1;
  const suffix = regionCode ? `_${regionCode}` : "";
  return `${ZOL_BASE_URL}/${bucket}/${num}/price${suffix}.shtml`;
}

/**
 * 仅提取 ZOL `price.shtml` 里的真实经销商报价（`class="price-href..."`）。
 * 严禁读取页面上的 `参考报价`（常为发售价）、过期京东卡片或侧边栏推荐商品价格。
 */
export function parseZolMerchantPricePage(html: string, category: BuildItemCategory): number[] {
  const prices: number[] = [];
  const re = /class="[^"]*\bprice-href\b[^"]*"[^>]*>[\s\S]{0,80}?(?:&yen;|￥|¥)\s*(\d+)/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(html)) !== null) {
    const yuan = Number(match[1]);
    if (!Number.isFinite(yuan) || yuan <= 0) continue;
    const priceCents = Math.round(yuan * 100);
    if (!isSaneCategoryPrice(category, priceCents)) continue;
    prices.push(priceCents);
  }
  return prices;
}

export type ZolMerchantPriceSummary = {
  medianPriceCents: number;
  minPriceCents: number;
  maxPriceCents: number;
  sampleCount: number;
  spreadRatio: number;
  highSpread: boolean;
  evidenceUrl: string;
};

/**
 * 汇总 ZOL 商家报价：
 * - ≥3 条且价差 >1.5x 时先按粗中位数剔除 <0.6x 或 >1.6x 的极端离群点；
 * - 最终仍有 ≥2 条且 max/min > 1.45 时标记 highSpread=true（拦截 2 家钓鱼低价+正常价假中点）。
 */
export function summarizeZolMerchantPrices(
  prices: readonly number[],
  evidenceUrl: string,
): ZolMerchantPriceSummary | null {
  if (prices.length === 0) return null;
  let finalSorted = [...prices].sort((a, b) => a - b);
  const rawMin = finalSorted[0]!;
  const rawMax = finalSorted[finalSorted.length - 1]!;
  if (finalSorted.length >= 3 && rawMin > 0 && rawMax / rawMin > 1.5) {
    const rawMed = trimmedMedianCents(finalSorted);
    if (rawMed !== null) {
      const filtered = finalSorted.filter((p) => p >= rawMed * 0.6 && p <= rawMed * 1.6);
      if (filtered.length >= 1) {
        finalSorted = filtered;
      }
    }
  }
  const medianPriceCents = trimmedMedianCents(finalSorted);
  if (medianPriceCents === null) return null;
  const minPriceCents = finalSorted[0]!;
  const maxPriceCents = finalSorted[finalSorted.length - 1]!;
  const spreadRatio = minPriceCents > 0 ? maxPriceCents / minPriceCents : 1;
  const highSpread = finalSorted.length >= 2 && spreadRatio > 1.45;
  return {
    medianPriceCents,
    minPriceCents,
    maxPriceCents,
    sampleCount: finalSorted.length,
    spreadRatio,
    highSpread,
    evidenceUrl,
  };
}

/**
 * 礼貌抓取单个 ZOL SKU 的真实商家报价：
 * - 先拉默认 `price.shtml`；样本 < 2 时再补拉上海（2）与广东（30）（不拉北京 1，防与默认页重复计数）；
 * - 遇到 403/429 立即返回 blocked: true；
 * - 无有效商家报价返回 data: null（绝不回退参考价）。
 */
export async function fetchZolMerchantPrices(
  zolProductId: string,
  category: BuildItemCategory,
  options: { delayMs?: number; timeoutMs?: number; fetchImpl?: typeof fetch } = {},
): Promise<{ ok: true; data: ZolMerchantPriceSummary | null } | { ok: false; blocked: boolean; error: string }> {
  const baseUrl = zolPricePageUrl(zolProductId);
  if (!baseUrl) return { ok: true, data: null };
  const fetchImpl = options.fetchImpl ?? fetch;
  const delayMs = Math.max(0, options.delayMs ?? 350);
  const timeoutMs = options.timeoutMs ?? 12_000;
  const decoder = new TextDecoder("gb18030");

  const headers = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    Accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "zh-CN,zh;q=0.9",
  };

  const regionCodes: Array<number | undefined> = [undefined, 2, 30];
  const collected: number[] = [];

  for (let i = 0; i < regionCodes.length; i += 1) {
    if (i > 0 && collected.length >= 2) break;
    if (i > 0 && delayMs > 0) await sleep(delayMs);
    const url = zolPricePageUrl(zolProductId, regionCodes[i]);
    if (!url) continue;
    try {
      const res = await fetchImpl(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
      if (res.status === 403 || res.status === 429) {
        return { ok: false, blocked: true, error: `HTTP ${res.status} at ${url}` };
      }
      if (!res.ok) continue;
      const html = decoder.decode(await res.arrayBuffer());
      collected.push(...parseZolMerchantPricePage(html, category));
    } catch (error) {
      if (i === 0) {
        return { ok: false, blocked: false, error: error instanceof Error ? error.message : String(error) };
      }
    }
  }

  if (collected.length === 0) return { ok: true, data: null };
  return {
    ok: true,
    data: summarizeZolMerchantPrices(collected, baseUrl),
  };
}

/** 低频礼貌拉取 ZOL 公开分类列表页（返回完整条目清单，供商家报价抓取阶段消费） */
export async function fetchZolCatalogList(options: FetchZolOptions = {}): Promise<{
  items: ZolCatalogListItem[];
  fetchedPages: number;
  failedPages: string[];
}> {
  const categories = options.categories ?? (Object.keys(ZOL_CATEGORY_SLUGS) as BuildItemCategory[]);
  const pagesPerCategory = Math.max(1, options.pagesPerCategory ?? 4);
  const delayMs = Math.max(0, options.delayMs ?? 450);
  const timeoutMs = options.timeoutMs ?? 12000;
  const decoder = new TextDecoder("gb18030");

  const items: ZolCatalogListItem[] = [];
  const failedPages: string[] = [];
  let fetchedPages = 0;
  let requestIndex = 0;

  for (const category of categories) {
    const slug = ZOL_CATEGORY_SLUGS[category];
    for (let page = 1; page <= pagesPerCategory; page += 1) {
      const url = page === 1 ? `${ZOL_BASE_URL}/${slug}/` : `${ZOL_BASE_URL}/${slug}/${page}.html`;
      if (requestIndex > 0 && delayMs > 0) await sleep(delayMs);
      requestIndex += 1;

      try {
        const res = await fetch(url, {
          headers: {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
            Accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8",
            "Accept-Language": "zh-CN,zh;q=0.9",
          },
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!res.ok) {
          failedPages.push(`${url} (HTTP ${res.status})`);
          if (res.status === 403 || res.status === 429) {
            return { items, fetchedPages, failedPages };
          }
          break;
        }
        const html = decoder.decode(await res.arrayBuffer());
        const liCount = (html.match(/data-follow-id="p\d+"/gi) ?? []).length;
        fetchedPages += 1;
        if (liCount === 0) break;

        const parsed = parseZolCatalogList(html, category);
        items.push(...parsed);
        options.onProgress?.({ category, page, parsed: parsed.length, url });
      } catch (error) {
        failedPages.push(`${url} (${error instanceof Error ? error.message : String(error)})`);
        break;
      }
    }
  }

  return { items, fetchedPages, failedPages };
}

export type FetchZolOptions = {
  categories?: BuildItemCategory[];
  pagesPerCategory?: number;
  delayMs?: number;
  timeoutMs?: number;
  onProgress?: (info: { category: BuildItemCategory; page: number; parsed: number; url: string }) => void;
};

/** 低频礼貌拉取 ZOL 公开分类列表页（GB18030 解码） */
export async function fetchZolQuotes(options: FetchZolOptions = {}): Promise<{
  quotes: ZolRawQuote[];
  fetchedPages: number;
  failedPages: string[];
  rawItemCount: number;
}> {
  const categories = options.categories ?? (Object.keys(ZOL_CATEGORY_SLUGS) as BuildItemCategory[]);
  const pagesPerCategory = Math.max(1, options.pagesPerCategory ?? 6);
  const delayMs = Math.max(0, options.delayMs ?? 500);
  const timeoutMs = options.timeoutMs ?? 12000;
  const decoder = new TextDecoder("gb18030");

  const quotes: ZolRawQuote[] = [];
  const failedPages: string[] = [];
  let fetchedPages = 0;
  let rawItemCount = 0;
  let requestIndex = 0;

  for (const category of categories) {
    const slug = ZOL_CATEGORY_SLUGS[category];
    for (let page = 1; page <= pagesPerCategory; page += 1) {
      const url = page === 1 ? `${ZOL_BASE_URL}/${slug}/` : `${ZOL_BASE_URL}/${slug}/${page}.html`;
      if (requestIndex > 0 && delayMs > 0) {
        await sleep(delayMs);
      }
      requestIndex += 1;

      try {
        const res = await fetch(url, {
          headers: {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
            Accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8",
            "Accept-Language": "zh-CN,zh;q=0.9",
          },
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!res.ok) {
          failedPages.push(`${url} (HTTP ${res.status})`);
          if (res.status === 403 || res.status === 429) {
            return { quotes, fetchedPages, failedPages, rawItemCount };
          }
          break;
        }
        const buf = await res.arrayBuffer();
        const html = decoder.decode(buf);
        const liCount = (html.match(/data-follow-id="p\d+"/gi) ?? []).length;
        fetchedPages += 1;
        rawItemCount += liCount;
        if (liCount === 0) break;

        const parsed = parseZolQuotePage(html, category);
        quotes.push(...parsed);
        options.onProgress?.({ category, page, parsed: parsed.length, url });
      } catch (error) {
        failedPages.push(`${url} (${error instanceof Error ? error.message : String(error)})`);
        break;
      }
    }
  }

  return { quotes, fetchedPages, failedPages, rawItemCount };
}

// ---------------------------------------------------------------------------
// 严格确定性 SKU 匹配（CN↔EN 别名展开 + 全品类变体守卫 + 规格词剥离）
// ---------------------------------------------------------------------------

const EXTRA_CN_BRAND_ALIASES: ReadonlyArray<[RegExp, string]> = [
  [/华硕|rog\b|tuf\b/i, "ASUS"],
  [/微星|msi\b/i, "MSI"],
  [/技嘉|aorus\b/i, "Gigabyte"],
  [/华擎|asrock\b/i, "ASRock"],
  [/七彩虹|igame\b|colorful\b/i, "Colorful"],
  [/铭瑄|maxsun\b/i, "Maxsun"],
  [/索泰|zotac\b/i, "Zotac"],
  [/影驰|galax\b|kfa2\b/i, "GALAX"],
  [/映众|inno3d\b/i, "Inno3D"],
  [/蓝宝石|sapphire\b/i, "Sapphire"],
  [/撼讯|powercolor\b/i, "PowerColor"],
  [/讯景|xfx\b/i, "XFX"],
  [/耕升|gainward\b/i, "Gainward"],
  [/盈通|yeston\b/i, "Yeston"],
  [/映泰|biostar\b/i, "Biostar"],
  [/金士顿|kingston\b|hyperx\b/i, "Kingston"],
  [/芝奇|g\.?skill\b/i, "G.Skill"],
  [/海盗船|美商海盗船|corsair\b/i, "Corsair"],
  [/英睿达|crucial\b/i, "Crucial"],
  [/十铨|teamgroup\b|t-force\b/i, "TEAMGROUP"],
  [/威刚|adata\b|xpg\b/i, "ADATA"],
  [/雷克沙|lexar\b/i, "Lexar"],
  [/光威|gloway\b/i, "Gloway"],
  [/阿斯加特|asgard\b/i, "Asgard"],
  [/金百达|kingbank\b/i, "KingBank"],
  [/科赋|klevv\b/i, "KLEVV"],
  [/宇瞻|apacer\b/i, "Apacer"],
  [/三星|samsung\b/i, "Samsung"],
  [/西部数据|西数|\bwd\b|wd_black|sandisk/i, "Western Digital"],
  [/海力士|sk\s*hynix|hynix/i, "SK Hynix"],
  [/铠侠|凯侠|kioxia\b/i, "Kioxia"],
  [/希捷|seagate\b|firecuda\b/i, "Seagate"],
  [/宏碁|掠夺者|acer\b|predator\b/i, "Acer"],
  [/致态|长江存储|zhitai\b/i, "Zhitai"],
  [/梵想|fanxiang\b/i, "Fanxiang"],
  [/朗科|netac\b/i, "Netac"],
  [/海韵|seasonic\b/i, "Seasonic"],
  [/振华|super\s*flower/i, "Super Flower"],
  [/曜越|thermaltake\b/i, "Thermaltake"],
  [/全汉|fsp\b/i, "FSP"],
  [/德商德静界|be\s*quiet/i, "be quiet!"],
  [/恩杰|nzxt\b/i, "NZXT"],
  [/联力|lian\s*-?\s*li/i, "Lian Li"],
  [/酷冷至尊|cooler\s*master/i, "Cooler Master"],
  [/安钛克|antec\b/i, "Antec"],
  [/九州风神|deepcool\b/i, "DeepCool"],
  [/长城|great\s*wall/i, "Great Wall"],
  [/航嘉|huntkey\b/i, "Huntkey"],
  [/先马|sama\b/i, "SAMA"],
  [/首席玩家|1stplayer/i, "1stPlayer"],
  [/鑫谷|segotep\b/i, "Segotep"],
  [/利民|thermalright\b/i, "Thermalright"],
  [/猫头鹰|noctua\b/i, "Noctua"],
  [/\barctic\b/i, "ARCTIC"],
  [/追风者|phanteks\b/i, "Phanteks"],
  [/分形工艺|fractal\b/i, "Fractal Design"],
  [/瓦尔基里|valkyrie\b/i, "Valkyrie"],
  [/id-?cooling/i, "ID-COOLING"],
  [/乔思伯|jonsbo\b/i, "Jonsbo"],
  [/君主|montech\b/i, "Montech"],
  [/\bamd\b/i, "AMD"],
  [/英特尔|\bintel\b/i, "Intel"],
  [/英伟达|\bnvidia\b/i, "NVIDIA"],
];

function resolveBrand(manufacturer?: string | null, name?: string | null): string | null {
  const matched = matchTier12Brand(manufacturer, name);
  if (matched) return matched.canonical;
  const hay = `${manufacturer ?? ""} ${name ?? ""}`.trim();
  for (const [re, canonical] of EXTRA_CN_BRAND_ALIASES) {
    if (re.test(hay)) return canonical;
  }
  return null;
}

/** 常见中文系列名 → 英文规范词（仅匹配用，绝不写入数据库或规格字段） */
const CN_SERIES_EXPANSIONS: ReadonlyArray<[RegExp, string]> = [
  [/重炮手/g, " tuf gaming "],
  [/吹雪/g, " rog strix "],
  [/猛禽/g, " rog strix "],
  [/夜神/g, " rog astral "],
  [/巨齿鲨/g, " ats "],
  [/魔龙/g, " gaming trio "],
  [/万图师/g, " ventus "],
  [/超龙/g, " suprim "],
  [/神龙/g, " vanguard "],
  [/暗影/g, " shadow "],
  [/迫击炮/g, " mortar "],
  [/战斧导弹/g, " tomahawk "],
  [/刀锋钛/g, " edge ti "],
  [/刀锋/g, " edge "],
  [/暗黑/g, " carbon "],
  [/火箭筒/g, " bazooka "],
  [/爆破弹/g, " bomber "],
  [/超级雕/g, " aorus master "],
  [/冰雕/g, " aorus elite ice "],
  [/小雕/g, " aorus elite "],
  [/雪鹰/g, " aero "],
  [/魔鹰/g, " gaming oc "],
  [/猎鹰/g, " eagle "],
  [/风魔/g, " windforce "],
  [/钢铁传奇/g, " steel legend "],
  [/太极/g, " taichi "],
  [/脉动/g, " pulse "],
  [/超白金/g, " nitro+ "],
  [/极地/g, " pure "],
  [/火神/g, " vulcan "],
  [/战斧/g, " battle ax "],
  [/水神/g, " neptune "],
  [/星曜/g, " boomstar "],
  [/金属大师/g, " metal master "],
  [/名人堂/g, " hof "],
  [/天启/g, " amp "],
  [/追风/g, " phoenix "],
  [/红魔/g, " red devil "],
  [/暗黑犬/g, " hellhound "],
  [/超级野兽/g, " beast "],
  [/叛逆者/g, " renegade "],
  [/复仇者/g, " vengeance "],
  [/统治者/g, " dominator "],
  [/幻锋戟/g, " trident z5 rgb "],
  [/焰锋戟/g, " trident z5 neo "],
  [/皇家戟/g, " trident z5 royal "],
  [/龙耀/g, " lancer "],
  [/炫光/g, " delta "],
  [/女武神/g, " valkyrie "],
  [/冰封/g, " frozen "],
  [/阿萨辛/g, " assassin "],
  [/海妖/g, " kraken "],
  [/趣造/g, " im01 "],
  [/包豪斯/g, " o11 "],
  [/洛基/g, " loki "],
  [/雷神/g, " thor "],
  [/峰睿/g, " vertex "],
  [/猎金部落|猎金/g, " greatwallgold "],
  [/雪景房|海景房/g, " "],
  [/小白龙/g, " white "],
  [/黑金版|黑金|纪念版|海力士|m-die|a-die|灯条|马甲条|普条/g, " "],
  [/白色|黑色|银色|灰色|粉色|白|黑/g, " "],
];

function expandCnAliases(raw: string): string {
  let text = raw.toLowerCase();
  for (const [re, replacement] of CN_SERIES_EXPANSIONS) {
    text = text.replace(re, replacement);
  }
  return text.replace(/\s+/g, " ").trim();
}

const GENERIC_TOKENS = new Set([
  "the", "and", "for", "with", "edition", "series", "gaming", "oc", "v2", "plus",
  "pcie", "nvme", "ssd", "m2", "atx", "atx3", "atx30", "atx31", "sfx", "sfxl", "matx", "itx",
  "ddr4", "ddr5", "d4", "d5", "rgb", "argb", "led", "usb", "gen", "type", "typec",
  "white", "black", "silver", "pink", "gray", "grey", "ice", "snow", "modular", "fully", "semi", "non",
  "gold", "platinum", "titanium", "bronze", "certified", "80plus", "80", "psu", "power", "supply",
  "cooler", "cpu", "gpu", "ram", "memory", "kit", "desktop", "retail", "box", "boxed", "udimm", "heatsink",
  "case", "tower", "mid", "full", "mini", "micro", "fan", "liquid", "aio", "air", "cfm", "airflow",
  "tempered", "glass", "side", "panel", "wifi", "wifi6", "wifi6e", "wifi7", "bt",
  "gddr6", "gddr6x", "gddr7", "geforce", "radeon", "rtx", "gtx", "rx", "arc",
  "nvidia", "amd", "intel", "ti", "super", "xt", "xtx", "gre", "expo", "xmp",
  "gb", "tb", "mhz", "mt", "cl", "w", "mm", "d", "o", "g", "f", "s", "we",
  "one", "click", "1click",
  // 中文通用词与品牌词
  "主板", "显卡", "内存", "硬盘", "固态", "固态硬盘", "电源", "散热器", "机箱", "系列",
  "台式机", "盒装", "全新", "国行", "行货", "静音", "侧透", "玻璃", "双通道", "套条",
  "马甲", "普条", "水冷", "风冷", "一体式", "一体", "塔式", "双塔", "单塔", "全模组",
  "半模组", "非模组", "金牌", "白金", "白金牌", "钛金牌", "铜牌", "银牌", "压纹线",
  "直出", "中塔", "全塔", "迷你", "小机箱", "新品", "版", "颗", "粒",
  "华硕", "微星", "技嘉", "华擎", "七彩虹", "铭瑄", "索泰", "影驰", "耕升", "映众",
  "蓝宝石", "撼讯", "讯景", "盈通", "映泰", "金士顿", "芝奇", "海盗船", "美商海盗船",
  "英睿达", "十铨", "威刚", "雷克沙", "光威", "阿斯加特", "金百达", "科赋", "宇瞻",
  "三星", "西部数据", "西数", "海力士", "铠侠", "凯侠", "希捷", "宏碁", "致态", "梵想",
  "朗科", "海韵", "振华", "曜越", "全汉", "恩杰", "联力", "酷冷至尊", "安钛克",
  "九州风神", "长城", "航嘉", "先马", "首席玩家", "鑫谷", "利民", "猫头鹰", "追风者",
  "分形工艺", "瓦尔基里", "乔思伯", "君主", "英特尔", "英伟达",
  "asus", "msi", "gigabyte", "asrock", "colorful", "maxsun", "zotac", "galax",
  "inno3d", "sapphire", "powercolor", "xfx", "gainward", "yeston", "biostar",
  "kingston", "gskill", "corsair", "crucial", "teamgroup", "adata", "lexar",
  "gloway", "asgard", "kingbank", "klevv", "apacer", "samsung", "wd", "kioxia",
  "seagate", "acer", "zhitai", "fanxiang", "netac", "seasonic", "super", "flower",
  "thermaltake", "fsp", "nzxt", "lian", "li", "antec", "deepcool", "coolermaster",
  "cooler", "master", "huntkey", "sama", "segotep", "thermalright", "noctua",
  "arctic", "phanteks", "fractal", "design", "valkyrie", "jonsbo", "montech", "idcooling",
  "great", "wall",
]);

/** 判断是否为纯粹的规格参数词（不应作为型号重叠得分来源；裸瓦数仅在电源品类剥离，以免误伤机箱 500/700 等型号） */
function isSpecNoiseToken(token: string, category?: BuildItemCategory): boolean {
  if (/^\d+(?:g|gb|tb|t|w|mm|mhz|mt)$/.test(token)) return true;
  if (/^(?:cl\d{2})$/.test(token)) return true;
  if (/^\d+g?b?[x×*]\d+g?b?$/.test(token)) return true;
  if (/^(?:120|240|280|360|420)$/.test(token)) return true;
  if (
    category === "psu" &&
    /^(?:400|450|500|550|600|650|700|750|800|850|900|1000|1050|1200|1250|1300|1500|1600)$/.test(token)
  ) {
    return true;
  }
  if (/^(?:2666|3000|3200|3600|4000|4800|5200|5600|6000|6400|6600|6800|7000|7200|7600|8000|8200|8400)$/.test(token)) return true;
  if (/^(?:3050|3060|3070|3080|3090|4060|4070|4080|4090|5060|5070|5080|5090|6750|7600|7650|7700|7800|7900|9060|9070)(?:ti|xt|xtx|gre|d|super)?$/.test(token)) return true;
  if (/^(?:x870e?|x670e?|b850m?|b840m?|b650e?m?|a620m?|z890m?|z790m?|b860m?|b760m?|b660m?|h810m?|h610m?|a520m?|b550m?)$/.test(token)) return true;
  return false;
}

function extractTokens(raw: string, category?: BuildItemCategory): Set<string> {
  const expanded = expandCnAliases(raw)
    .replace(/g\.?skill/g, "gskill")
    .replace(/cooler\s+master/g, "coolermaster")
    .replace(/atx\s*3\.?\d?/g, " ")
    .replace(/m\.2/g, "m2")
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, " ");
  const out = new Set<string>();
  for (const token of expanded.split(/\s+/)) {
    if (!token || token.length < 2) continue;
    if (GENERIC_TOKENS.has(token)) continue;
    if (isSpecNoiseToken(token, category)) continue;
    if (/^\d+$/.test(token) && token.length < 3) continue;
    out.add(token);
  }
  return out;
}

function overlapCount(a: Set<string>, b: Set<string>): number {
  let count = 0;
  for (const item of a) {
    if (b.has(item)) count += 1;
  }
  return count;
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  const inter = overlapCount(a, b);
  return inter / (a.size + b.size - inter);
}

// --- CPU ---
function extractCpuCode(text: string): string | null {
  const s = text.toLowerCase();
  const ryzen = s.match(/\b(9950x3d|9900x3d|9800x3d|9600x3d|9950x|9900x|9700x|9600x|7950x3d|7900x3d|7800x3d|7600x3d|7950x|7900x|7700x|7700|7600x|7600|7500f|7400f|5950x|5900xt|5900x|5800x3d|5800xt|5800x|5700x3d|5700x|5600x|5600gt|5600g|5600|5500gt|5500|8700g|8600g|8500g|8400f)\b/);
  if (ryzen) return `ryzen-${ryzen[1]}`;
  const core = s.match(/\b(14900ks|14900kf|14900k|14900f|14900|14700kf|14700k|14700f|14700|14600kf|14600k|14500|14400f|14400|14100f|14100|13900ks|13900kf|13900k|13700kf|13700k|13600kf|13600k|13500|13490f|13400f|13400|13100f|13100|12900kf|12900k|12700kf|12700k|12700f|12700|12600kf|12600k|12490f|12400f|12400|12100f|12100)\b/);
  if (core) return `core-${core[1]}`;
  const ultra = s.match(/(?:ultra\s*[579]\s*|core\s*ultra\s*[579]\s*|\b)(285k|265kf|265k|265f|265|245kf|245k|235|225f|225)\b/);
  if (ultra) return `ultra-${ultra[1]}`;
  return null;
}

// --- Motherboard ---
function extractMbChipsetAndSuffix(text: string): { chipset: string; suffix: string | null } | null {
  const s = text.toLowerCase();
  const m = s.match(/\b(x870e|x870|x670e|x670|b850m|b850|b840m|b840|b650em|b650e|b650m|b650|a620m|a620|z890m|z890|z790m|z790|b860m|b860|b760m|b760|b660m|b660|h810m|h810|h610m|h610|a520m|b550m|b550)(?:-([a-z0-9]{1,8}))?\b/);
  if (!m) return null;
  const suffix = m[2] && m[2] !== "wifi" && m[2] !== "d4" && m[2] !== "d5" ? m[2] : null;
  return { chipset: m[1]!, suffix };
}

function extractDdrGen(text: string): "ddr4" | "ddr5" | null {
  const s = text.toLowerCase();
  const has4 = /\bddr4\b|\bd4\b/.test(s);
  const has5 = /\bddr5\b|\bd5\b/.test(s);
  if (has4 && !has5) return "ddr4";
  if (has5 && !has4) return "ddr5";
  return null;
}

function hasWifiToken(text: string): boolean {
  return /wi-?fi|无线网卡|\bax\b|\bbe\b/i.test(text);
}

// --- GPU ---
function extractGpuChip(text: string): string | null {
  const s = text.toLowerCase().replace(/[-_]/g, " ");
  const patterns: ReadonlyArray<[RegExp, string]> = [
    [/\brtx\s*5090\s*d\b/, "rtx5090d"],
    [/\brtx\s*5090\b/, "rtx5090"],
    [/\brtx\s*5080\b/, "rtx5080"],
    [/\brtx\s*5070\s*ti\b/, "rtx5070ti"],
    [/\brtx\s*5070\b/, "rtx5070"],
    [/\brtx\s*5060\s*ti\b/, "rtx5060ti"],
    [/\brtx\s*5060\b/, "rtx5060"],
    [/\brtx\s*4090\s*d\b/, "rtx4090d"],
    [/\brtx\s*4090\b/, "rtx4090"],
    [/\brtx\s*4080\s*super\b/, "rtx4080super"],
    [/\brtx\s*4080\b/, "rtx4080"],
    [/\brtx\s*4070\s*ti\s*super\b/, "rtx4070tisuper"],
    [/\brtx\s*4070\s*ti\b/, "rtx4070ti"],
    [/\brtx\s*4070\s*super\b/, "rtx4070super"],
    [/\brtx\s*4070\b/, "rtx4070"],
    [/\brtx\s*4060\s*ti\b/, "rtx4060ti"],
    [/\brtx\s*4060\b/, "rtx4060"],
    [/\brtx\s*3060\s*ti\b/, "rtx3060ti"],
    [/\brtx\s*3060\b/, "rtx3060"],
    [/\brtx\s*3050\b/, "rtx3050"],
    [/\brx\s*9070\s*xt\b/, "rx9070xt"],
    [/\brx\s*9070\s*gre\b/, "rx9070gre"],
    [/\brx\s*9070\b/, "rx9070"],
    [/\brx\s*9060\s*xt\b/, "rx9060xt"],
    [/\brx\s*9060\b/, "rx9060"],
    [/\brx\s*7900\s*xtx\b/, "rx7900xtx"],
    [/\brx\s*7900\s*xt\b/, "rx7900xt"],
    [/\brx\s*7900\s*gre\b/, "rx7900gre"],
    [/\brx\s*7800\s*xt\b/, "rx7800xt"],
    [/\brx\s*7700\s*xt\b/, "rx7700xt"],
    [/\brx\s*7650\s*gre\b/, "rx7650gre"],
    [/\brx\s*7600\s*xt\b/, "rx7600xt"],
    [/\brx\s*7600\b/, "rx7600"],
    [/\brx\s*6750\s*gre\b/, "rx6750gre"],
    [/\barc\s*b580\b/, "arcb580"],
    [/\barc\s*b570\b/, "arcb570"],
  ];
  for (const [re, key] of patterns) {
    if (re.test(s)) return key;
  }
  return null;
}

function extractVramGb(text: string): number | null {
  const m = text.match(/\b(6|8|10|12|16|20|24|32)\s*g(?:b)?\b/i);
  return m ? Number(m[1]) : null;
}

// --- RAM ---
function extractRamSpec(text: string, spec?: Record<string, unknown>): {
  gen: "ddr4" | "ddr5" | null;
  totalGb: number | null;
  speedMhz: number | null;
  kitCount: number | null;
} {
  const s = text.toLowerCase();
  const gen =
    (typeof spec?.["ddrType"] === "string" ? extractDdrGen(spec["ddrType"]) : null) ??
    extractDdrGen(s);

  let totalGb: number | null =
    typeof spec?.["capacityGb"] === "number" && Number.isFinite(spec["capacityGb"])
      ? spec["capacityGb"]
      : null;
  let kitCount: number | null =
    typeof spec?.["sticks"] === "number" && Number.isFinite(spec["sticks"])
      ? spec["sticks"]
      : null;

  const mult = s.match(/(?:^|[\s(（])(8|16|24|32|48|64)\s*(?:gb|g)?\s*[x×*]\s*(1|2|4)(?:[\s)）]|$)/);
  const multRev = s.match(/(?:^|[\s(（])(1|2|4)\s*[x×*]\s*(8|16|24|32|48|64)\s*(?:gb|g)?(?:[\s)）]|$)/);
  if (mult) {
    if (totalGb === null) totalGb = Number(mult[1]) * Number(mult[2]);
    if (kitCount === null) kitCount = Number(mult[2]);
  } else if (multRev) {
    if (totalGb === null) totalGb = Number(multRev[2]) * Number(multRev[1]);
    if (kitCount === null) kitCount = Number(multRev[1]);
  } else {
    if (totalGb === null) {
      const single = s.match(/\b(8|16|24|32|48|64|96|128)\s*g(?:b)?\b/);
      if (single) totalGb = Number(single[1]);
    }
    if (kitCount === null && /单条/.test(s)) {
      kitCount = 1;
    }
  }

  let speedMhz: number | null =
    typeof spec?.["speedMhz"] === "number" && Number.isFinite(spec["speedMhz"])
      ? spec["speedMhz"]
      : null;
  if (speedMhz === null) {
    const sp = s.match(/\b(2666|3000|3200|3600|4000|4800|5200|5600|6000|6400|6600|6800|7000|7200|7600|8000|8200|8400)\s*(?:mhz|mt\/s)?\b/);
    if (sp) speedMhz = Number(sp[1]);
  }

  return { gen, totalGb, speedMhz, kitCount };
}

// --- Storage ---
function normalizeCapacityTier(gb: number): string | null {
  if (gb >= 450 && gb <= 530) return "500gb";
  if (gb >= 950 && gb <= 1050) return "1tb";
  if (gb >= 1900 && gb <= 2100) return "2tb";
  if (gb >= 3800 && gb <= 4200) return "4tb";
  if (gb >= 7600 && gb <= 8400) return "8tb";
  return null;
}

function extractStorageTier(text: string, spec?: Record<string, unknown>): string | null {
  if (typeof spec?.["capacityGb"] === "number" && Number.isFinite(spec["capacityGb"])) {
    const tier = normalizeCapacityTier(spec["capacityGb"]);
    if (tier) return tier;
  }
  const s = text.toLowerCase();
  const tb = s.match(/\b(1|2|4|8)\s*t(?:b)?\b/);
  if (tb) return `${tb[1]}tb`;
  const gb = s.match(/\b(480|500|512|960|1000|1024|2000|2048|4000|4096)\s*g(?:b)?\b/);
  if (gb) return normalizeCapacityTier(Number(gb[1]));
  return null;
}

const STORAGE_MODEL_PATTERNS: readonly string[] = [
  "990 evo plus", "990 evo", "990 pro", "980 pro", "970 evo plus", "9100 pro",
  "sn8100", "sn850x", "sn7100", "sn770", "sn5000", "sn580", "sn350",
  "t705", "t700", "t500", "p3 plus", "p310", "p3", "p5 plus",
  "kc3000", "fury renegade", "nv3", "nv2",
  "tipro9000", "tipro7000", "tiplus7100", "ti600", "pc005",
  "exceria pro", "se10", "rc20", "sd10", "g2",
  "gm7000", "gm7", "gm3500", "nm790", "nm710", "nm800pro", "ares",
  "p44 pro", "p41", "s70 blade", "mp700 pro", "mp700", "mp600 pro", "mp600",
  "m482", "m480 pro", "m480", "m450", "firecuda 530", "firecuda 540",
  "s880", "s770", "s660", "s500 pro", "kp260", "nv7000", "nv5000",
];

function extractStorageModel(text: string): string | null {
  const s = text.toLowerCase().replace(/[-_]/g, " ").replace(/\s+/g, " ");
  for (const model of STORAGE_MODEL_PATTERNS) {
    const compact = model.replace(/\s+/g, "");
    if (s.includes(model) || s.replace(/\s+/g, "").includes(compact)) {
      return model;
    }
  }
  return null;
}

// --- PSU ---
function extractWattage(text: string, spec?: Record<string, unknown>): number | null {
  if (typeof spec?.["ratedWatts"] === "number" && Number.isFinite(spec["ratedWatts"])) {
    return spec["ratedWatts"];
  }
  const m = text.toLowerCase().match(/\b(400|450|500|550|600|650|700|750|800|850|900|1000|1050|1200|1250|1300|1500|1600)\s*w\b/);
  return m ? Number(m[1]) : null;
}

function extractPsuEfficiency(text: string, spec?: Record<string, unknown>): string | null {
  const raw = typeof spec?.["rating"] === "string" ? spec["rating"] : text;
  const s = raw.toLowerCase();
  if (/titanium|钛金/.test(s)) return "titanium";
  if (/platinum|白金/.test(s)) return "platinum";
  if (/gold|金牌/.test(s)) return "gold";
  if (/silver|银牌/.test(s)) return "silver";
  if (/bronze|铜牌/.test(s)) return "bronze";
  return null;
}

// --- Cooler ---
function extractCoolerKind(text: string, spec?: Record<string, unknown>): "aio" | "air" | null {
  if (spec?.["coolerType"] === "aio" || spec?.["coolerType"] === "air") return spec["coolerType"];
  const s = text.toLowerCase();
  if (/水冷|一体式|\baio\b|liquid|coreliquid|kraken|ryujin|ryuo|hydroshift|galahad|frozen.*(360|240|280|420)|aqua\s*elite|lt720|ls720|le720|lq360/.test(s)) {
    return "aio";
  }
  if (/风冷|双塔|单塔|热管|下压/.test(s)) return "air";
  return null;
}

function extractRadiatorMm(text: string, spec?: Record<string, unknown>): number | null {
  if (typeof spec?.["radiatorMm"] === "number" && Number.isFinite(spec["radiatorMm"])) {
    return spec["radiatorMm"];
  }
  const m = text.match(/\b(120|240|280|360|420)\b/);
  return m ? Number(m[1]) : null;
}

/** 提取散热器/显卡/电源子品牌线（防止 ROG STRIX / TX 天选 / TUF 互相误配） */
function extractSubBrand(text: string): "rog" | "tuf" | "tx" | "prime" | null {
  const s = text.toLowerCase();
  if (/\brog\b|\bstrix\b|吹雪|猛禽|夜神/.test(s)) return "rog";
  if (/\btuf\b|重炮手/.test(s)) return "tuf";
  if (/\btx\b|天选/.test(s)) return "tx";
  if (/\bprime\b/.test(s)) return "prime";
  return null;
}

const CHIP_MAKER_ONLY = new Set(["NVIDIA", "AMD", "Intel"]);

function scoreCandidate(
  quote: ZolRawQuote,
  quoteBrand: string,
  quoteTokens: Set<string>,
  entry: CatalogMatchEntry,
): { score: number; matchKey: string } | null {
  const entryText = `${entry.name} ${entry.nameZh ?? ""}`;
  const entryBrand = resolveBrand(entry.manufacturer, entryText);
  if (!entryBrand || entryBrand !== quoteBrand) return null;

  switch (quote.category) {
    case "cpu": {
      if (TRAY_CPU_RE.test(quote.rawName) && !TRAY_CPU_RE.test(entryText)) return null;
      const qCode = extractCpuCode(quote.rawName);
      const eCode = extractCpuCode(entryText);
      if (!qCode || !eCode || qCode !== eCode) return null;
      return { score: 100, matchKey: `cpu:${qCode}` };
    }

    case "motherboard": {
      const qMb = extractMbChipsetAndSuffix(quote.rawName);
      const eMb = extractMbChipsetAndSuffix(entryText);
      if (!qMb || !eMb || qMb.chipset !== eMb.chipset) return null;
      // 严格后缀守卫：B760M-PLUS 绝不匹配 B760M-E；Z890-A 绝不匹配 Z890-F
      if (qMb.suffix && eMb.suffix && qMb.suffix !== eMb.suffix) return null;
      if ((qMb.suffix === null) !== (eMb.suffix === null) && (qMb.suffix || eMb.suffix)) {
        return null;
      }
      const qDdr = extractDdrGen(quote.rawName);
      const eDdr =
        (typeof entry.spec["ramType"] === "string" ? extractDdrGen(entry.spec["ramType"]) : null) ??
        extractDdrGen(entryText);
      if (qDdr && eDdr !== qDdr) return null;
      if (eDdr && qDdr && qDdr !== eDdr) return null;
      if (hasWifiToken(quote.rawName) !== hasWifiToken(entryText)) return null;
      // MAX 与 II/III 代际变体守卫
      if (/\bmax\b/i.test(quote.rawName) !== /\bmax\b/i.test(entryText)) return null;
      if (/\bii\b/i.test(quote.rawName) !== /\bii\b/i.test(entryText)) return null;

      const eTokens = extractTokens(entryText, quote.category);
      const overlap = overlapCount(quoteTokens, eTokens);
      if (overlap < 1) return null;
      return {
        score: 60 + overlap * 10 + Math.round(jaccard(quoteTokens, eTokens) * 20),
        matchKey: `mb:${quoteBrand}:${qMb.chipset}:${qMb.suffix ?? ""}`,
      };
    }

    case "gpu": {
      const qIsFe = REFERENCE_GPU_RE.test(quote.rawName);
      const eIsFe = REFERENCE_GPU_RE.test(entryText);
      if (qIsFe !== eIsFe) return null;
      const qChip = extractGpuChip(quote.rawName);
      const eChip =
        (typeof entry.spec["gpuChip"] === "string" ? extractGpuChip(entry.spec["gpuChip"]) : null) ??
        extractGpuChip(entryText);
      if (!qChip || !eChip || qChip !== eChip) return null;
      const qVram = extractVramGb(quote.rawName);
      const eVram =
        (typeof entry.spec["vramGb"] === "number" ? entry.spec["vramGb"] : null) ??
        extractVramGb(entryText);
      if (qVram && eVram && qVram !== eVram) return null;

      // 芯片级参考卡（如 NVIDIA RTX 5070）只需品牌+芯片精确一致
      if (CHIP_MAKER_ONLY.has(quoteBrand)) {
        return { score: 85, matchKey: `gpu-chip:${quoteBrand}:${qChip}` };
      }

      const qSub = extractSubBrand(quote.rawName);
      const eSub = extractSubBrand(entryText);
      if (qSub && eSub && qSub !== eSub) return null;

      const eTokens = extractTokens(entryText, quote.category);
      const overlap = overlapCount(quoteTokens, eTokens);
      if (overlap < 1) return null;
      return { score: 65 + overlap * 10 + Math.round(jaccard(quoteTokens, eTokens) * 20), matchKey: `gpu:${quoteBrand}:${qChip}` };
    }

    case "ram": {
      const qRam = extractRamSpec(quote.rawName);
      const eRam = extractRamSpec(entryText, entry.spec);
      if (!qRam.gen || !eRam.gen || qRam.gen !== eRam.gen) return null;
      if (!qRam.totalGb || !eRam.totalGb || qRam.totalGb !== eRam.totalGb) return null;
      if (!qRam.speedMhz || !eRam.speedMhz || qRam.speedMhz !== eRam.speedMhz) return null;
      if (qRam.kitCount && eRam.kitCount && qRam.kitCount !== eRam.kitCount) return null;

      const eTokens = extractTokens(entryText, quote.category);
      const overlap = overlapCount(quoteTokens, eTokens);
      if (overlap < 1) return null;
      return {
        score: 70 + overlap * 8 + Math.round(jaccard(quoteTokens, eTokens) * 20),
        matchKey: `ram:${quoteBrand}:${qRam.gen}:${qRam.totalGb}:${qRam.speedMhz}`,
      };
    }

    case "storage": {
      const qTier = extractStorageTier(quote.rawName);
      const eTier = extractStorageTier(entryText, entry.spec);
      if (!qTier || !eTier || qTier !== eTier) return null;
      const qModel = extractStorageModel(quote.rawName);
      const eModel = extractStorageModel(entryText);
      if (!qModel || !eModel || qModel !== eModel) return null;
      return { score: 95, matchKey: `ssd:${quoteBrand}:${qModel}:${qTier}` };
    }

    case "psu": {
      const qW = extractWattage(quote.rawName);
      const eW = extractWattage(entryText, entry.spec);
      if (!qW || !eW || qW !== eW) return null;
      const qEff = extractPsuEfficiency(quote.rawName);
      const eEff = extractPsuEfficiency(entryText, entry.spec);
      if (qEff && eEff && qEff !== eEff) return null;
      const qSub = extractSubBrand(quote.rawName);
      const eSub = extractSubBrand(entryText);
      if (qSub && eSub && qSub !== eSub) return null;

      const eTokens = extractTokens(entryText, quote.category);
      const overlap = overlapCount(quoteTokens, eTokens);
      if (overlap < 1) return null;
      return { score: 65 + overlap * 10 + Math.round(jaccard(quoteTokens, eTokens) * 20), matchKey: `psu:${quoteBrand}:${qW}` };
    }

    case "cooler": {
      const qKind = extractCoolerKind(quote.rawName);
      const eKind = extractCoolerKind(entryText, entry.spec);
      if (qKind && eKind && qKind !== eKind) return null;
      const qSub = extractSubBrand(quote.rawName);
      const eSub = extractSubBrand(entryText);
      if (qSub && eSub && qSub !== eSub) return null;
      if (qKind === "aio" || eKind === "aio") {
        const qRad = extractRadiatorMm(quote.rawName);
        const eRad = extractRadiatorMm(entryText, entry.spec);
        if (qRad && eRad && qRad !== eRad) return null;
        if ((qRad === null) !== (eRad === null)) return null;
      }
      const eTokens = extractTokens(entryText, quote.category);
      const overlap = overlapCount(quoteTokens, eTokens);
      if (overlap < 1) return null;
      return { score: 60 + overlap * 12 + Math.round(jaccard(quoteTokens, eTokens) * 20), matchKey: `cooler:${quoteBrand}` };
    }

    case "case": {
      if (/\bflow\b/i.test(quote.rawName) !== /\bflow\b/i.test(entryText)) return null;
      if (/\bvision\b/i.test(quote.rawName) !== /\bvision\b/i.test(entryText)) return null;
      if (/\bevo\b/i.test(quote.rawName) !== /\bevo\b/i.test(entryText)) return null;
      const eTokens = extractTokens(entryText, quote.category);
      const overlap = overlapCount(quoteTokens, eTokens);
      if (overlap < 1) return null;
      const j = jaccard(quoteTokens, eTokens);
      if (overlap < 2 && j < 0.5) return null;
      return { score: 50 + overlap * 12 + Math.round(j * 30), matchKey: `case:${quoteBrand}` };
    }
  }
}

/** 将一条 ZOL 报价严格匹配至同品类活跃目录条目；无唯一确定匹配返回 null */
export function matchZolQuoteToCatalog(
  quote: ZolRawQuote,
  catalogEntries: readonly CatalogMatchEntry[],
): ZolSkuMatch | null {
  if (BUNDLE_NAME_RE.test(quote.rawName)) return null;
  const quoteBrand = resolveBrand(null, quote.rawName);
  if (!quoteBrand) return null;
  const quoteTokens = extractTokens(quote.rawName, quote.category);

  let best: ZolSkuMatch | null = null;
  let tied = false;
  for (const entry of catalogEntries) {
    if (entry.category !== quote.category) continue;
    const scored = scoreCandidate(quote, quoteBrand, quoteTokens, entry);
    if (!scored) continue;
    if (!best || scored.score > best.score) {
      best = { quote, entry, score: scored.score, matchKey: scored.matchKey };
      tied = false;
    } else if (scored.score === best.score) {
      if (quote.category !== "cpu") {
        tied = true;
      }
    }
  }
  if (!best || tied) return null;
  return best;
}

/** 将匹配到同一 SKU 的多条报价聚合为稳健截尾中位数（分） */
export function aggregateMatchedQuotes(matches: readonly ZolSkuMatch[]): AggregatedMarketQuote[] {
  const groups = new Map<string, ZolSkuMatch[]>();
  for (const match of matches) {
    const id = match.entry.id;
    const bucket = groups.get(id);
    if (bucket) bucket.push(match);
    else groups.set(id, [match]);
  }

  const aggregated: AggregatedMarketQuote[] = [];
  for (const [canonicalProductId, group] of groups) {
    const prices = group.map((m) => m.quote.priceCents);
    const medianPriceCents = trimmedMedianCents(prices);
    if (medianPriceCents === null) continue;
    const first = group[0]!;
    let rep = first.quote;
    let minDiff = Math.abs(first.quote.priceCents - medianPriceCents);
    for (const m of group.slice(1)) {
      const diff = Math.abs(m.quote.priceCents - medianPriceCents);
      if (diff < minDiff) {
        minDiff = diff;
        rep = m.quote;
      }
    }
    aggregated.push({
      canonicalProductId,
      category: first.entry.category,
      productName: first.entry.nameZh ?? first.entry.name,
      medianPriceCents,
      sampleCount: group.length,
      representativeUrl: rep.evidenceUrl,
      rawNames: [...new Set(group.map((m) => m.quote.rawName))],
    });
  }
  return aggregated;
}
