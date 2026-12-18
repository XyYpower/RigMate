import { test, expect } from "@playwright/test";

/**
 * 会话时间线视图（agent-ui P2）：/design/[id] 默认形态。
 * 断言时间线折叠（用户消息 / 工具块 / 方案卡 / 追问）+ 修订续流 + 工作台入口。
 */

async function createDesignViaApi(page: import("@playwright/test").Page, rawInput: string): Promise<string> {
  const response = await page.request.post("/api/design", { data: { rawInput } });
  expect(response.ok()).toBeTruthy();
  const data = await response.json();
  return data.result.request.id as string;
}

test("会话时间线：生成事件折叠成流，方案卡可接受进入 DIY", async ({ page }) => {
  const designId = await createDesignViaApi(page, "2 万预算，白色海景房，主要做视频剪辑和玩 3A 游戏");
  await page.goto(`/design/${designId}`);
  await page.waitForLoadState("domcontentloaded");

  // 对话式会话：助手先复述目标与预算打法（模型零参与的模板叙述）
  await expect(page.locator(".session-user-text").first()).toContainText("2 万预算");
  await expect(page.getByTestId("session-assistant-text").first()).toContainText("预算 20,000 元");
  await expect(page.getByTestId("session-assistant-text").filter({ hasText: "我核验了" })).toHaveCount(1);
  const card = page.locator(".session-proposal-card");
  await expect(card).toBeVisible();
  // 运行结束后「过程」默认折叠；展开后逐类目检索折叠成一行分组摘要（8 类）
  const steps = page.getByTestId("session-steps").first();
  await expect(steps.locator(":scope > summary")).toContainText(/过程 · \d+ 步/);
  await steps.locator(":scope > summary").click();
  const catalogGroup = page.locator(".session-tool").filter({ hasText: "检索目录" }).first();
  await expect(catalogGroup).toBeVisible();
  await expect(catalogGroup.locator(".session-tool-summary")).toContainText("8 类");
  await expect(catalogGroup.locator(".session-tool-summary")).toContainText(/命中 \d+ 个候选/);
  // 兼容结论保留在核验清单相位行；机械相位与内部术语不进用户时间线
  await expect(page.locator(".session-timeline")).toContainText("核验清单");
  await expect(page.locator(".session-timeline")).not.toContainText("安全筛查");
  await expect(page.locator(".session-timeline")).not.toContainText("质量门");
  // 状态词来自统一词表：方案待用户确认
  await expect(page.getByTestId("session-run-status")).toHaveText("待确认");

  // 方案卡：标题 / 版本 / 预算标尺 / 配件行 / 动作
  await expect(card.locator(".session-proposal-version")).toContainText("方案 v1");
  await expect(card.locator(".budget-ruler")).toContainText("预算 ¥20,000");
  await expect(card.locator(".session-proposal-parts li")).toHaveCount(8);
  const accept = card.getByRole("button", { name: "接受这一版" });
  await expect(accept).toBeEnabled();
  await accept.click();
  await expect(page).toHaveURL(/\/diy\?project=[0-9a-f-]+/);
});

test("会话时间线：信息不足时给出追问卡片与补充入口", async ({ page }) => {
  const designId = await createDesignViaApi(page, "帮我配一台电脑");
  await page.goto(`/design/${designId}`);
  await page.waitForLoadState("domcontentloaded");

  await expect(page.locator(".session-question-text").first()).toContainText(/用途/);
  // 追问只在时间线的追问卡里出现一次：没有页面级横幅，入口按钮就挂在卡上
  await expect(page.locator(".session-question-text")).toHaveCount(1);
  await expect(page.locator(".session-needs-input")).toHaveCount(0);
  await expect(page.getByTestId("session-run-status")).toHaveText("待补充");
  await page.getByRole("button", { name: "补充目标" }).click();
  await expect(page.getByRole("textbox", { name: "补充你的装机目标" })).toBeFocused();
});

test("会话时间线：追问后在会话页补充目标即可开始生成（P3）", async ({ page }) => {
  const designId = await createDesignViaApi(page, "帮我配一台电脑");
  await page.goto(`/design/${designId}`);
  await page.waitForLoadState("domcontentloaded");
  await expect(page.locator(".session-question-text").first()).toBeVisible();

  const composer = page.getByRole("textbox", { name: "补充你的装机目标" });
  await composer.fill("预算 2 万，主要玩 3A 游戏和视频剪辑");
  await page.getByRole("button", { name: "重新搭配" }).click();

  await expect(page.locator(".session-proposal-card").first()).toBeVisible({ timeout: 30_000 });
  // 补充指令作为用户消息进入时间线
  await expect(page.locator(".session-user-text").filter({ hasText: "预算 2 万" })).toBeVisible();
});

test("方案会话列表：列出最近会话并可进入（P3）", async ({ page }) => {
  const designId = await createDesignViaApi(page, "8000 预算，玩游戏，机箱要小");
  await page.goto("/design");
  await page.waitForLoadState("domcontentloaded");

  const item = page.locator(".session-list-item").filter({ hasText: "8000 预算" }).first();
  await expect(item).toBeVisible();
  await item.click();
  await expect(page).toHaveURL(new RegExp(`/design/${designId}`));
});

test("会话时间线：修订输入提交后续流生成第 2 版方案卡", async ({ page }) => {
  const designId = await createDesignViaApi(page, "2 万预算，白色海景房，剪辑和游戏");
  await page.goto(`/design/${designId}`);
  await page.waitForLoadState("domcontentloaded");
  await expect(page.locator(".session-proposal-card").first()).toBeVisible();

  const composer = page.getByRole("textbox", { name: "继续调整这套方案" });
  await composer.fill("预算压到 4000");
  await page.getByRole("button", { name: "发送修改" }).click();

  // 第 2 轮 divider 出现 + 新方案卡 v2（预算跌破档位线）
  await expect(page.locator(".session-run-divider").filter({ hasText: "第 2 轮" })).toBeVisible({ timeout: 20_000 });
  await expect(page.locator(".session-proposal-version").filter({ hasText: "方案 v2" })).toBeVisible({ timeout: 20_000 });
  // 修订指令作为用户消息进入时间线；助手先复述这次调整，再说新版本的核验结论
  await expect(page.locator(".session-user-text").filter({ hasText: "预算压到 4000" })).toBeVisible();
  await expect(page.getByTestId("session-assistant-text").filter({ hasText: "预算调整为 4,000 元" })).toBeVisible({
    timeout: 20_000,
  });
  await expect(page.getByTestId("session-run-status")).toHaveText("待确认", { timeout: 20_000 });
});

test("会话时间线：方案卡可跳转完整工作台", async ({ page }) => {
  const designId = await createDesignViaApi(page, "8000 预算，玩游戏");
  await page.goto(`/design/${designId}`);
  await page.waitForLoadState("domcontentloaded");
  await expect(page.locator(".session-proposal-card").first()).toBeVisible();

  await page.locator(".session-workbench-link").first().click();
  await expect(page).toHaveURL(/\?view=workbench/);
  await expect(page.getByRole("heading", { name: "核验台" })).toBeVisible();
});
