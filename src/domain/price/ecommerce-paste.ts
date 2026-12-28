import type { BuildItemCategory } from "@/domain/build/types";
import { isSaneCategoryPrice, trimmedMedianCents } from "./cleaning";

/**
 * 电商搜索页粘贴文本清洗与市场均价聚合器（纯函数，零 infra 依赖）。
 *
 * 适用场景：用户在自己已登录的浏览器打开京东 / 拼多多 / 淘宝搜索页，全选或复制商品列表粘贴进来，
 * 自动剥离 UI 噪音、踢掉套装/定金/配件/二手、按品类合理区间过滤，再计算截尾中位数作为真实电商均价。
 */

export type ParsedEcommerceListing = {
  title: string;
  priceCents: number;
  rawPrice: string;
};

export type EcommerceCatalogEntry = {
  id: string;
  category: BuildItemCategory;
  name: string;
  nameZh?: string | null;
  manufacturer?: string | null;
  spec: Record<string, unknown>;
};

export type AggregatedPasteMatch = {
  canonicalProductId: string;
  category: BuildItemCategory;
  productName: string;
  medianPriceCents: number;
  minPriceCents: number;
  maxPriceCents: number;
  sampleCount: number;
  sampleTitles: string[];
};

const BUNDLE_OR_JUNK_RE =
  /套装|板\s*u|cpu\s*\+\s*主板|主板\s*\+\s*cpu|整机|组装机|主机|定金|订金|补差|运费|螺丝|支架|扣具|散热片|硅脂|延长线|二手|拆机|矿卡|维修|坏件|保护盖|开盖器|工包/i;

const UI_NOISE_LINE_RE =
  /^(?:自营|京东物流|京尊达|京东国际|京东秒杀|百亿补贴|官方旗舰店|旗舰店|专营店|官方立减|先用后付|运费险|包邮|极速退款|满\s*\d+\s*减\s*\d+|券|广告|看相似|对比|关注|加入购物车|立即购买|找相似|回头客|热销|好评\s*\d+%?|\d+万?\+?\s*条?评价|\d+万?\+?\s*人付款|已售\s*\d+.*|.*自营旗舰店|.*专卖店|.*官方店|.*数码店|.*电脑店|.*装机店)$/;

const PURE_PRICE_LINE_RE = /^[¥￥]?\s*(\d{2,6}(?:\.\d{1,2})?)\s*(?:元|起|到手价?|券后价?|补贴价?)?$/;

const INLINE_TAIL_PRICE_RE = /^(.*?)\s+[¥￥]\s*(\d{2,6}(?:\.\d{1,2})?)\s*(?:元|起)?$/;
const INLINE_TAIL_NUM_RE = /^(.*?)\s+(\d{2,6}(?:\.\d{1,2})?)\s*(?:元)?$/;

function toPriceCents(raw: string): number | null {
  const num = Number(raw.replace(/[,，\s]/g, ""));
  if (!Number.isFinite(num) || num <= 0) return null;
  return Math.round(num * 100);
}

function isLikelyTitleLine(line: string): boolean {
  if (line.length < 4 || line.length > 180) return false;
  if (UI_NOISE_LINE_RE.test(line)) return false;
  if (PURE_PRICE_LINE_RE.test(line)) return false;
  if (/^\d[\d.,万+人条%]*$/.test(line)) return false;
  if (/^(?:领券|叠加|到手|券后|补贴后|预估|参考|促销)/.test(line)) return false;
  return /[a-zA-Z\u4e00-\u9fff]{2}/.test(line);
}

/** 从京东 / 拼多多 / 淘宝搜索页复制的原始文本中提取商品标题 + 价格 */
export function extractEcommerceListings(
  rawText: string,
  category: BuildItemCategory,
): { listings: ParsedEcommerceListing[]; rejectedCount: number; rejectedSamples: string[] } {
  const lines = rawText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  const listings: ParsedEcommerceListing[] = [];
  const rejectedSamples: string[] = [];
  let rejectedCount = 0;

  let pendingPrice: { cents: number; raw: string } | null = null;
  let pendingTitle: string | null = null;

  const pushCandidate = (title: string, cents: number, raw: string) => {
    const cleanTitle = title.replace(/\s+/g, " ").trim().slice(0, 160);
    if (!cleanTitle) return;
    if (BUNDLE_OR_JUNK_RE.test(cleanTitle)) {
      rejectedCount += 1;
      if (rejectedSamples.length < 5) rejectedSamples.push(`${cleanTitle} (非单件/套装/配件)`);
      return;
    }
    if (!isSaneCategoryPrice(category, cents)) {
      rejectedCount += 1;
      if (rejectedSamples.length < 5) rejectedSamples.push(`${cleanTitle} ¥${raw} (超出合理区间)`);
      return;
    }
    listings.push({ title: cleanTitle, priceCents: cents, rawPrice: raw });
  };

  for (const line of lines) {
    // 1) 单行「型号 ¥价格」或「型号 价格」
    const inlineCurrency = line.match(INLINE_TAIL_PRICE_RE);
    if (inlineCurrency && isLikelyTitleLine(inlineCurrency[1]!.trim())) {
      const cents = toPriceCents(inlineCurrency[2]!);
      if (cents !== null) {
        pushCandidate(inlineCurrency[1]!, cents, inlineCurrency[2]!);
        pendingPrice = null;
        pendingTitle = null;
        continue;
      }
    }
    const inlineNum = line.match(INLINE_TAIL_NUM_RE);
    if (inlineNum && !/^\d+$/.test(inlineNum[1]!.trim()) && isLikelyTitleLine(inlineNum[1]!.trim()) && line.split(/\s+/).length >= 2) {
      const cents = toPriceCents(inlineNum[2]!);
      if (cents !== null) {
        // 避免把「RTX 5070」末尾的芯片数字当成价格
        const yuan = cents / 100;
        const looksLikeChipNumber =
          !/\.\d{1,2}$/.test(inlineNum[2]!) &&
          /^(?:rtx|gtx|rx|b|z|x|i\d|r\d)$/i.test(inlineNum[1]!.trim().split(/\s+/).pop() ?? "");
        if (!looksLikeChipNumber && isSaneCategoryPrice(category, cents) && yuan >= 40) {
          pushCandidate(inlineNum[1]!, cents, inlineNum[2]!);
          pendingPrice = null;
          pendingTitle = null;
          continue;
        }
      }
    }

    // 2) 独立价格行（京东常见：价格行在标题前；淘宝/拼多多常见：价格行在标题后）
    const priceMatch = line.match(PURE_PRICE_LINE_RE);
    if (priceMatch) {
      const cents = toPriceCents(priceMatch[1]!);
      if (cents !== null) {
        if (pendingTitle) {
          pushCandidate(pendingTitle, cents, priceMatch[1]!);
          pendingTitle = null;
          pendingPrice = null;
        } else {
          pendingPrice = { cents, raw: priceMatch[1]! };
        }
      }
      continue;
    }

    // 3) 过滤纯 UI 噪音行
    if (UI_NOISE_LINE_RE.test(line)) continue;

    // 4) 标题行
    if (isLikelyTitleLine(line)) {
      if (pendingPrice) {
        pushCandidate(line, pendingPrice.cents, pendingPrice.raw);
        pendingPrice = null;
        pendingTitle = null;
      } else {
        pendingTitle = line;
      }
    }
  }

  return { listings, rejectedCount, rejectedSamples };
}

/** 针对指定目标 SKU 的简易变体防撞守卫（当用户手动选定目标型号粘贴搜索页时使用） */
function hasVariantConflict(title: string, targetText: string, category: BuildItemCategory): boolean {
  const t = title.toLowerCase();
  const e = targetText.toLowerCase();

  if (category === "gpu") {
    const tokens = ["ti", "super", "xt", "xtx", "gre"];
    for (const tok of tokens) {
      const re = new RegExp(`\\b${tok}\\b`, "i");
      if (re.test(t) !== re.test(e)) return true;
    }
  }
  if (category === "cpu") {
    const tCode = t.match(/\b(14\d{3}[a-z]{0,2}|13\d{3}[a-z]{0,2}|12\d{3}[a-z]{0,2}|9\d{3}x?3?d?|7\d{3}x?3?d?|5\d{3}x?3?d?|2[468]5k?f?)\b/);
    const eCode = e.match(/\b(14\d{3}[a-z]{0,2}|13\d{3}[a-z]{0,2}|12\d{3}[a-z]{0,2}|9\d{3}x?3?d?|7\d{3}x?3?d?|5\d{3}x?3?d?|2[468]5k?f?)\b/);
    if (tCode && eCode && tCode[1] !== eCode[1]) return true;
  }
  if (category === "ram") {
    if (/\bddr4\b|\bd4\b/.test(t) && /\bddr5\b|\bd5\b/.test(e)) return true;
    if (/\bddr5\b|\bd5\b/.test(t) && /\bddr4\b|\bd4\b/.test(e)) return true;
  }
  if (category === "storage") {
    const capT = t.match(/\b(1|2|4|8)\s*t(?:b)?\b/)?.[1];
    const capE = e.match(/\b(1|2|4|8)\s*t(?:b)?\b/)?.[1];
    if (capT && capE && capT !== capE) return true;
  }
  return false;
}

/** 聚合电商搜索页粘贴文本：支持单 SKU 靶向取均价，也支持多型号自动匹配 */
export function aggregateEcommercePaste(input: {
  rawText: string;
  category: BuildItemCategory;
  catalogEntries: readonly EcommerceCatalogEntry[];
  targetCanonicalId?: string;
  matcher?: (
    listing: ParsedEcommerceListing,
    entries: readonly EcommerceCatalogEntry[],
  ) => EcommerceCatalogEntry | null;
}): {
  extractedCount: number;
  rejectedCount: number;
  rejectedSamples: string[];
  unmatchedCount: number;
  matches: AggregatedPasteMatch[];
} {
  const { listings, rejectedCount: rawRejected, rejectedSamples } = extractEcommerceListings(
    input.rawText,
    input.category,
  );
  const categoryEntries = input.catalogEntries.filter((e) => e.category === input.category);

  let rejectedCount = rawRejected;
  let unmatchedCount = 0;

  // 模式 A：用户明确指定了目标 SKU（例如搜索 "9800X3D" 页面整页粘贴）
  if (input.targetCanonicalId) {
    const target = categoryEntries.find((e) => e.id === input.targetCanonicalId);
    if (!target) {
      return {
        extractedCount: listings.length,
        rejectedCount,
        rejectedSamples,
        unmatchedCount: listings.length,
        matches: [],
      };
    }
    const targetText = `${target.name} ${target.nameZh ?? ""}`;
    const kept: ParsedEcommerceListing[] = [];
    for (const listing of listings) {
      if (hasVariantConflict(listing.title, targetText, input.category)) {
        rejectedCount += 1;
        if (rejectedSamples.length < 5) rejectedSamples.push(`${listing.title} (型号/变体不一致)`);
        continue;
      }
      if (input.matcher) {
        const matched = input.matcher(listing, [target]);
        if (matched || !hasVariantConflict(listing.title, targetText, input.category)) {
          kept.push(listing);
        }
      } else {
        kept.push(listing);
      }
    }
    if (kept.length === 0) {
      return {
        extractedCount: listings.length,
        rejectedCount,
        rejectedSamples,
        unmatchedCount: 0,
        matches: [],
      };
    }
    const prices = kept.map((l) => l.priceCents).sort((a, b) => a - b);
    const medianPriceCents = trimmedMedianCents(prices);
    if (medianPriceCents === null) {
      return {
        extractedCount: listings.length,
        rejectedCount,
        rejectedSamples,
        unmatchedCount: 0,
        matches: [],
      };
    }
    return {
      extractedCount: listings.length,
      rejectedCount,
      rejectedSamples,
      unmatchedCount: 0,
      matches: [
        {
          canonicalProductId: target.id,
          category: target.category,
          productName: target.nameZh ?? target.name,
          medianPriceCents,
          minPriceCents: prices[0]!,
          maxPriceCents: prices[prices.length - 1]!,
          sampleCount: kept.length,
          sampleTitles: kept.slice(0, 5).map((l) => l.title),
        },
      ],
    };
  }

  // 模式 B：未指定目标 SKU，对整页商品自动匹配多个活跃目录条目
  const groups = new Map<string, { entry: EcommerceCatalogEntry; items: ParsedEcommerceListing[] }>();
  for (const listing of listings) {
    const matched = input.matcher ? input.matcher(listing, categoryEntries) : null;
    if (!matched) {
      unmatchedCount += 1;
      continue;
    }
    const bucket = groups.get(matched.id);
    if (bucket) bucket.items.push(listing);
    else groups.set(matched.id, { entry: matched, items: [listing] });
  }

  const matches: AggregatedPasteMatch[] = [];
  for (const { entry, items } of groups.values()) {
    const prices = items.map((l) => l.priceCents).sort((a, b) => a - b);
    const medianPriceCents = trimmedMedianCents(prices);
    if (medianPriceCents === null) continue;
    matches.push({
      canonicalProductId: entry.id,
      category: entry.category,
      productName: entry.nameZh ?? entry.name,
      medianPriceCents,
      minPriceCents: prices[0]!,
      maxPriceCents: prices[prices.length - 1]!,
      sampleCount: items.length,
      sampleTitles: items.slice(0, 5).map((l) => l.title),
    });
  }
  matches.sort((a, b) => b.sampleCount - a.sampleCount || a.productName.localeCompare(b.productName));

  return {
    extractedCount: listings.length,
    rejectedCount,
    rejectedSamples,
    unmatchedCount,
    matches,
  };
}
