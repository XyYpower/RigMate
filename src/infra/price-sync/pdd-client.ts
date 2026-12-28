import { createHash } from "node:crypto";
import type { BuildItemCategory } from "@/domain/build/types";
import { isSaneCategoryPrice, trimmedMedianCents } from "@/domain/price/cleaning";
import { matchZolQuoteToCatalog, type CatalogMatchEntry } from "./zol-quotes";

/**
 * 拼多多官方开放平台（多多进宝 `pdd.ddk.goods.search`）免费 API 客户端。
 *
 * 免费申请入口：
 *   1) https://open.pinduoduo.com 注册个人开发者并选择「多多进宝推手」角色
 *   2) https://jinbao.pinduoduo.com 绑定个人推广位（PID，可选）
 *   3) 创建应用后免费申请 `pdd.ddk.goods.search` 权限，填入 `.env.local`：
 *      PDD_CLIENT_ID=...
 *      PDD_CLIENT_SECRET=...
 *      PDD_PID=...   （可选）
 */

export const PDD_GATEWAY_URL = "https://gw-api.pinduoduo.com/api/router";

export type PddConfig = {
  clientId: string;
  clientSecret: string;
  pid?: string;
  gatewayUrl?: string;
};

export type PddGoodsOffer = {
  goodsSign?: string;
  goodsId?: number | string;
  goodsName: string;
  mallName?: string;
  /** 拼团价（分） */
  minGroupPriceCents: number;
  /** 优惠券面额（分） */
  couponDiscountCents: number;
  /** 券后实际到手价（分） */
  actualPriceCents: number;
  salesTip?: string;
};

export type PddCleanedResult = {
  medianPriceCents: number;
  minPriceCents: number;
  maxPriceCents: number;
  sampleCount: number;
  keptOffers: PddGoodsOffer[];
  rejectedCount: number;
};

const BUNDLE_OR_JUNK_RE =
  /套装|板\s*u|cpu\s*\+\s*主板|主板\s*\+\s*cpu|整机|主机|组装机|定金|订金|补差|运费|螺丝|支架|扣具|散热片|硅脂|延长线|二手|拆机|矿卡|维修|坏件|保护盖|开盖器|工包/i;

/** 拼多多开放平台标准 MD5 签名：secret + 按 key 升序拼接 k+v + secret，结果大写 */
export function signPddRequest(clientSecret: string, params: Record<string, string>): string {
  const sorted = Object.keys(params)
    .sort()
    .map((key) => `${key}${params[key]}`)
    .join("");
  return createHash("md5").update(`${clientSecret}${sorted}${clientSecret}`, "utf8").digest("hex").toUpperCase();
}

type RawPddGoodsItem = {
  goods_sign?: string;
  goods_id?: number | string;
  goods_name?: string;
  mall_name?: string;
  min_group_price?: number;
  has_coupon?: boolean;
  coupon_discount?: number;
  sales_tip?: string;
};

export async function searchPddDdkGoods(input: {
  config: PddConfig;
  keyword: string;
  page?: number;
  pageSize?: number;
  sortType?: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}): Promise<{ ok: true; offers: PddGoodsOffer[] } | { ok: false; errorCode?: string | number; errorMessage: string }> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const gatewayUrl = input.config.gatewayUrl ?? PDD_GATEWAY_URL;
  const timestamp = String(Math.floor(Date.now() / 1000));

  const params: Record<string, string> = {
    type: "pdd.ddk.goods.search",
    client_id: input.config.clientId,
    timestamp,
    data_type: "JSON",
    version: "V1",
    keyword: input.keyword,
    page: String(input.page ?? 1),
    page_size: String(Math.min(Math.max(input.pageSize ?? 30, 10), 100)),
    sort_type: String(input.sortType ?? 6), // 6 = 按销量降序，优先反映主流成交价
  };
  if (input.config.pid?.trim()) {
    params.pid = input.config.pid.trim();
  }
  params.sign = signPddRequest(input.config.clientSecret, params);

  const body = new URLSearchParams(params);
  try {
    const res = await fetchImpl(gatewayUrl, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
      body,
      signal: AbortSignal.timeout(input.timeoutMs ?? 12_000),
    });
    if (!res.ok) {
      return { ok: false, errorCode: res.status, errorMessage: `HTTP ${res.status}` };
    }
    const payload = (await res.json()) as {
      error_response?: { error_code?: number; error_msg?: string; sub_msg?: string };
      goods_search_response?: { goods_list?: RawPddGoodsItem[] };
    };
    if (payload.error_response) {
      return {
        ok: false,
        errorCode: payload.error_response.error_code,
        errorMessage: payload.error_response.sub_msg ?? payload.error_response.error_msg ?? "拼多多接口返回错误",
      };
    }

    const list = payload.goods_search_response?.goods_list ?? [];
    const offers: PddGoodsOffer[] = [];
    for (const item of list) {
      const name = item.goods_name?.trim() ?? "";
      const minGroup = typeof item.min_group_price === "number" ? Math.round(item.min_group_price) : 0;
      const coupon =
        item.has_coupon && typeof item.coupon_discount === "number" ? Math.round(item.coupon_discount) : 0;
      const actualPriceCents = Math.max(0, minGroup - coupon);
      if (!name || actualPriceCents <= 0) continue;
      offers.push({
        goodsSign: item.goods_sign,
        goodsId: item.goods_id,
        goodsName: name,
        mallName: item.mall_name,
        minGroupPriceCents: minGroup,
        couponDiscountCents: coupon,
        actualPriceCents,
        salesTip: item.sales_tip,
      });
    }
    return { ok: true, offers };
  } catch (error) {
    return { ok: false, errorMessage: error instanceof Error ? error.message : String(error) };
  }
}

/** 针对指定 SKU 清洗多多进宝候选报价：踢掉套装/配件/定金/错变体，返回稳健截尾中位数 */
export function cleanPddOffersForSku(
  category: BuildItemCategory,
  entry: CatalogMatchEntry,
  offers: readonly PddGoodsOffer[],
): PddCleanedResult | null {
  const keptOffers: PddGoodsOffer[] = [];
  let rejectedCount = 0;

  for (let i = 0; i < offers.length; i += 1) {
    const offer = offers[i]!;
    if (BUNDLE_OR_JUNK_RE.test(offer.goodsName)) {
      rejectedCount += 1;
      continue;
    }
    if (!isSaneCategoryPrice(category, offer.actualPriceCents)) {
      rejectedCount += 1;
      continue;
    }
    const matched = matchZolQuoteToCatalog(
      {
        zolProductId: String(offer.goodsId ?? i),
        category,
        rawName: offer.goodsName,
        priceCents: offer.actualPriceCents,
        evidenceUrl: "https://mobile.yangkeduo.com/",
      },
      [entry],
    );
    if (!matched) {
      rejectedCount += 1;
      continue;
    }
    keptOffers.push(offer);
  }

  if (keptOffers.length === 0) return null;
  const prices = keptOffers.map((o) => o.actualPriceCents).sort((a, b) => a - b);
  const medianPriceCents = trimmedMedianCents(prices);
  if (medianPriceCents === null) return null;
  return {
    medianPriceCents,
    minPriceCents: prices[0]!,
    maxPriceCents: prices[prices.length - 1]!,
    sampleCount: keptOffers.length,
    keptOffers,
    rejectedCount,
  };
}
