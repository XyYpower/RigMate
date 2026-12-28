import type { BuildItemCategory } from "@/domain/build/types";
import { isSaneCategoryPrice } from "@/domain/price/cleaning";
import type { ZolRawQuote } from "./zol-quotes";

/**
 * 天极网产品库（product.yesky.com）公开报价解析与低频礼貌采集器。
 *
 * 与 ZOL 商家报价互补：覆盖全部 8 个 PC 配件品类（含单容量 SSD、电源、散热、机箱），
 * 仅提取单个 SKU 的整数报价；跳过区间价、套装、整机、停产与暂无报价条目。
 */

export const YESKY_BASE_URL = "https://product.yesky.com";

export const YESKY_CATEGORY_SLUGS: Record<BuildItemCategory, string> = {
  cpu: "cpu",
  motherboard: "mainboard",
  gpu: "graphiccard",
  ram: "memory",
  storage: "ssd",
  psu: "power",
  cooler: "cooler",
  case: "chassis",
};

const NON_RETAIL_RE = /暂无报价|即将上市|概念产品|已停产|停产|预售定金|订金/;
const BUNDLE_RE = /套装|礼盒|板\s*u|cpu\s*\+\s*主板|主板\s*\+\s*cpu|整机|组装机|主机|拆机|二手|工包/i;

function decodeEntities(input: string): string {
  return input
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&nbsp;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** 解析单个天极网分类列表页 HTML，返回通过品类合理区间校验的单 SKU 报价 */
export function parseYeskyQuotePage(html: string, category: BuildItemCategory): ZolRawQuote[] {
  const results: ZolRawQuote[] = [];
  const startIdx = html.indexOf('id="prolist"');
  const slice = startIdx >= 0 ? html.slice(startIdx) : html;
  const blocks = slice.split(/<div class="list\b[^"]*"[^>]*>/i).slice(1);

  for (let i = 0; i < blocks.length; i += 1) {
    const rawBlock = blocks[i]!;
    // 截断到分页区或列表结束，避免误扫推荐位
    const pageBreak = rawBlock.search(/<div class="(?:page|listbox_bottom|footer)\b/i);
    const block = pageBreak >= 0 ? rawBlock.slice(0, pageBreak) : rawBlock;
    if (NON_RETAIL_RE.test(block)) continue;

    const titleMatch = block.match(/<h2[^>]*>\s*<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>\s*<\/h2>/i);
    if (!titleMatch) continue;

    const href = titleMatch[1]!.trim();
    const evidenceUrl = href.startsWith("http")
      ? href
      : href.startsWith("//")
        ? `https:${href}`
        : `${YESKY_BASE_URL}${href.startsWith("/") ? "" : "/"}${href}`;

    const rawName = decodeEntities(titleMatch[2]!.replace(/<[^>]+>/g, " "));
    if (!rawName || BUNDLE_RE.test(rawName)) continue;

    const priceMatch = block.match(/<h3[^>]*class="[^"]*\borange\b[^"]*"[^>]*>[\s\S]*?<a[^>]*>([\s\S]*?)<\/a>/i);
    if (!priceMatch) continue;
    const priceText = decodeEntities(priceMatch[1]!.replace(/<[^>]+>/g, ""));
    // 严格仅接受单一整数价，拒绝区间价（如 ￥359-1799）
    const cleanDigits = priceText.replace(/[,，\s￥¥元起]/g, "");
    if (!/^\d+$/.test(cleanDigits)) continue;

    const priceCents = Math.round(Number(cleanDigits) * 100);
    if (!isSaneCategoryPrice(category, priceCents)) continue;

    const idMatch = href.match(/\/product\/\d+\/(\d+)\/?/);
    const zolProductId = idMatch ? `yesky-${idMatch[1]!}` : `yesky-${category}-${i}`;
    results.push({ zolProductId, category, rawName, priceCents, evidenceUrl });
  }
  return results;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export type FetchYeskyOptions = {
  categories?: BuildItemCategory[];
  pagesPerCategory?: number;
  delayMs?: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  onProgress?: (info: { category: BuildItemCategory; page: number; parsed: number; url: string }) => void;
};

/** 低频礼貌拉取天极网公开分类列表页（GB18030 解码，遇 403/429 即停） */
export async function fetchYeskyQuotes(options: FetchYeskyOptions = {}): Promise<{
  quotes: ZolRawQuote[];
  fetchedPages: number;
  failedPages: string[];
}> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const categories = options.categories ?? (Object.keys(YESKY_CATEGORY_SLUGS) as BuildItemCategory[]);
  const pagesPerCategory = Math.max(1, options.pagesPerCategory ?? 5);
  const delayMs = Math.max(0, options.delayMs ?? 450);
  const timeoutMs = options.timeoutMs ?? 12_000;
  const decoder = new TextDecoder("gb18030");

  const quotes: ZolRawQuote[] = [];
  const failedPages: string[] = [];
  let fetchedPages = 0;
  let requestIndex = 0;

  for (const category of categories) {
    const slug = YESKY_CATEGORY_SLUGS[category];
    for (let page = 1; page <= pagesPerCategory; page += 1) {
      const url = page === 1 ? `${YESKY_BASE_URL}/${slug}/` : `${YESKY_BASE_URL}/${slug}/list${page}.html`;
      if (requestIndex > 0 && delayMs > 0) await sleep(delayMs);
      requestIndex += 1;

      try {
        const res = await fetchImpl(url, {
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
            return { quotes, fetchedPages, failedPages };
          }
          break;
        }
        const html = decoder.decode(await res.arrayBuffer());
        fetchedPages += 1;
        const parsed = parseYeskyQuotePage(html, category);
        if (parsed.length === 0 && page > 1) break;
        quotes.push(...parsed);
        options.onProgress?.({ category, page, parsed: parsed.length, url });
      } catch (error) {
        failedPages.push(`${url} (${error instanceof Error ? error.message : String(error)})`);
        break;
      }
    }
  }

  return { quotes, fetchedPages, failedPages };
}
