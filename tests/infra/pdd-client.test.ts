import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  cleanPddOffersForSku,
  searchPddDdkGoods,
  signPddRequest,
  type PddGoodsOffer,
} from "@/infra/price-sync/pdd-client";

describe("PDD DDK client", () => {
  it("computes deterministic uppercase MD5 signature", () => {
    const params = { b: "2", a: "1" };
    const secret = "test-secret";
    const expected = createHash("md5")
      .update(`${secret}a1b2${secret}`, "utf8")
      .digest("hex")
      .toUpperCase();
    expect(signPddRequest(secret, params)).toBe(expected);
  });

  it("subtracts coupon discount from min_group_price and handles API errors", async () => {
    const mockFetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        goods_search_response: {
          goods_list: [
            {
              goods_id: 123,
              goods_name: "AMD 锐龙7 9800X3D 盒装 CPU",
              mall_name: "百亿补贴",
              min_group_price: 289900,
              has_coupon: true,
              coupon_discount: 20000,
              sales_tip: "已拼1万+",
            },
          ],
        },
      }),
    });

    const okRes = await searchPddDdkGoods({
      config: { clientId: "cid", clientSecret: "sec" },
      keyword: "9800X3D",
      fetchImpl: mockFetch as unknown as typeof fetch,
    });
    expect(okRes.ok).toBe(true);
    if (okRes.ok) {
      expect(okRes.offers[0]?.actualPriceCents).toBe(269900);
    }

    const errFetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        error_response: { error_code: 50001, error_msg: "无权限" },
      }),
    });
    const errRes = await searchPddDdkGoods({
      config: { clientId: "cid", clientSecret: "sec" },
      keyword: "9800X3D",
      fetchImpl: errFetch as unknown as typeof fetch,
    });
    expect(errRes.ok).toBe(false);
    if (!errRes.ok) {
      expect(errRes.errorCode).toBe(50001);
    }
  });

  it("filters out bundles, deposits, and wrong variants when cleaning PDD offers", () => {
    const entry = {
      id: "hw-amd-9800x3d",
      category: "cpu" as const,
      name: "AMD Ryzen 7 9800X3D",
      nameZh: "锐龙7 9800X3D",
      manufacturer: "AMD",
      spec: { socket: "AM5" },
    };

    const offers: PddGoodsOffer[] = [
      { goodsName: "AMD 锐龙7 9800X3D 盒装全新", minGroupPriceCents: 265900, couponDiscountCents: 0, actualPriceCents: 265900 },
      { goodsName: "AMD 锐龙7 9800X3D 盒装国行", minGroupPriceCents: 269900, couponDiscountCents: 0, actualPriceCents: 269900 },
      { goodsName: "AMD Ryzen 7 9800X3D 全新盒装", minGroupPriceCents: 274900, couponDiscountCents: 0, actualPriceCents: 274900 },
      { goodsName: "AMD 锐龙7 9800X3D + B850M 主板套装", minGroupPriceCents: 389900, couponDiscountCents: 0, actualPriceCents: 389900 },
      { goodsName: "AMD 锐龙7 7800X3D 盒装", minGroupPriceCents: 219900, couponDiscountCents: 0, actualPriceCents: 219900 },
      { goodsName: "AMD 9800X3D 保护盖支架", minGroupPriceCents: 1900, couponDiscountCents: 0, actualPriceCents: 1900 },
    ];

    const cleaned = cleanPddOffersForSku("cpu", entry, offers);
    expect(cleaned).not.toBeNull();
    expect(cleaned?.sampleCount).toBe(3);
    expect(cleaned?.rejectedCount).toBe(3);
    expect(cleaned?.medianPriceCents).toBe(269900);
    expect(cleaned?.minPriceCents).toBe(265900);
    expect(cleaned?.maxPriceCents).toBe(274900);
  });
});
