import { trimmedMedianCents } from "./cleaning";

/**
 * 多源第三方行情交叉比价（纯函数）。
 *
 * 规则：
 * - 单源报价：标为 single_source，交由调用方按常规异常跳变守卫处理；
 * - 多源报价且最大最小偏差 ≤ maxSpreadRatio（默认 35%）：标为 consensus，取稳健截尾中位数作为融合均价；
 * - 多源报价且偏差 > maxSpreadRatio：标为 divergent，严禁自动覆盖已审核价，留待人工复核。
 */

export type MarketSourceQuote = {
  source: string;
  priceCents: number;
  sampleCount: number;
  evidenceUrl?: string;
};

export type CrossCompareResult = {
  status: "single_source" | "consensus" | "divergent";
  priceCents: number;
  minPriceCents: number;
  maxPriceCents: number;
  spreadRatio: number | null;
  sources: string[];
};

export function crossCompareMarketQuotes(
  quotes: readonly MarketSourceQuote[],
  maxSpreadRatio = 0.35,
): CrossCompareResult | null {
  const valid = quotes.filter(
    (q) => Number.isFinite(q.priceCents) && Number.isInteger(q.priceCents) && q.priceCents > 0,
  );
  if (valid.length === 0) return null;

  const prices = valid.map((q) => q.priceCents).sort((a, b) => a - b);
  const sources = [...new Set(valid.map((q) => q.source))];
  const minPriceCents = prices[0]!;
  const maxPriceCents = prices[prices.length - 1]!;
  const median = trimmedMedianCents(prices);
  if (median === null) return null;

  if (valid.length === 1) {
    return {
      status: "single_source",
      priceCents: median,
      minPriceCents,
      maxPriceCents,
      spreadRatio: null,
      sources,
    };
  }

  const spreadRatio = (maxPriceCents - minPriceCents) / minPriceCents;
  return {
    status: spreadRatio <= maxSpreadRatio ? "consensus" : "divergent",
    priceCents: median,
    minPriceCents,
    maxPriceCents,
    spreadRatio,
    sources,
  };
}
