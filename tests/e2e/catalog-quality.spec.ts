import { test, expect } from "@playwright/test";

test("M36 数据质量只读报表：质量状态、队列计数与关键字段完整率可见", async ({ page }) => {
  await page.goto("/hardware");

  // 数据底座与质量报表已折叠为"数据是怎么来的"（v3：消费者主任务是检索），展开后可见
  await page.getByText(/这 [\d,]+ 条数据是怎么来的/).click();
  await expect(page.getByRole("heading", { name: "数据质量" })).toBeVisible();
  await expect(page.getByText("已核验", { exact: true })).toBeVisible();
  await expect(page.getByText("有参考资料", { exact: true })).toBeVisible();
  await expect(page.getByText(/来源冲突（[\d.]+%）/)).toBeVisible();
  await expect(page.getByText(/来源过期（[\d.]+%）/)).toBeVisible();
  await expect(page.getByText(/待审核（新品 \d+、缺字段 \d+、冲突 \d+、过期 \d+）/)).toBeVisible();

  // 硬件资料页默认展示目录条目后，页面会出现多张表；质量表按数据质量面板锚点精确定位
  const qualityTable = page.locator('[aria-labelledby="catalog-quality-title"] table');
  await expect(qualityTable.getByRole("columnheader", { name: "关键字段完整率" })).toBeVisible();
  await expect(qualityTable.getByRole("columnheader", { name: "条目" })).toBeVisible();
  await expect(page.getByText(/每条的规格都有出处/)).toBeVisible();
});
