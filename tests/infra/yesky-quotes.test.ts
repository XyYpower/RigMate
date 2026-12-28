import { describe, expect, it } from "vitest";
import { parseYeskyQuotePage } from "@/infra/price-sync/yesky-quotes";

describe("Yesky quote parser", () => {
  it("parses single-SKU quotes across categories and rejects ranges, bundles, and insane prices", () => {
    const html = `
      <div class="listboxk blue" id="prolist">
        <div class="list blue">
          <h2><a href="//product.yesky.com/product/1196/1196385/">AMD锐龙5 7500F处理器(r5)</a></h2>
          <span><h3 class="orange"><a href="//product.yesky.com/product/1196/1196385/">￥949</a></h3></span>
        </div>
        <div class="list blue">
          <h2><a href="//product.yesky.com/product/1196/1196999/">三星 990 PRO 系列</a></h2>
          <span><h3 class="orange"><a href="//product.yesky.com/product/1196/1196999/">￥359-1799</a></h3></span>
        </div>
        <div class="list blue">
          <h2><a href="//product.yesky.com/product/1196/1197000/">AMD锐龙7 9800X3D + 主板套装</a></h2>
          <span><h3 class="orange"><a href="//product.yesky.com/product/1196/1197000/">￥3999</a></h3></span>
        </div>
        <div class="list blue">
          <h2><a href="//product.yesky.com/product/1196/1197001/">异常低价 CPU</a></h2>
          <span><h3 class="orange"><a href="//product.yesky.com/product/1196/1197001/">￥20</a></h3></span>
        </div>
        <div class="list blue">
          <h2><a href="//product.yesky.com/product/1196/1197002/">已停产的老 CPU</a></h2>
          <span><h3 class="orange"><a href="//product.yesky.com/product/1196/1197002/">￥899</a></h3></span>
        </div>
      </div>
    `;

    expect(parseYeskyQuotePage(html, "cpu")).toEqual([
      {
        zolProductId: "yesky-1196385",
        category: "cpu",
        rawName: "AMD锐龙5 7500F处理器(r5)",
        priceCents: 94900,
        evidenceUrl: "https://product.yesky.com/product/1196/1196385/",
      },
    ]);
  });
});
