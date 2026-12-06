import { expect, test, type Page } from "@playwright/test";
import { E2E_PASSWORD } from "../../playwright.config";

async function login(page: Page) {
  await page.goto("/admin");
  await expect(page).toHaveURL(/\/admin\/login/);
  await page.getByLabel("密码").fill(E2E_PASSWORD);
  await page.getByRole("button", { name: "登录" }).click();
  await expect(page).toHaveURL(/\/admin$/);
}

test("wrong password is rejected", async ({ page }) => {
  await page.goto("/admin/login");
  await page.getByLabel("密码").fill("nope");
  await page.getByRole("button", { name: "登录" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "密码错误" })).toBeVisible();
});

test("review flow: confirm AI answers, then publish and unpublish", async ({ page }) => {
  await login(page);
  await page.getByRole("link", { name: /E2E Sample Test/ }).click();

  const publish = page.getByRole("button", { name: "发布", exact: true });
  await expect(publish).toBeDisabled();
  await expect(page.getByText("待确认 30")).toBeVisible();

  // Picture crops are served through the authenticated asset route.
  const crop = page.locator("#item-1 img").first();
  await crop.scrollIntoViewIfNeeded();
  await expect.poll(() => crop.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth)).toBeGreaterThan(0);

  // Changing an answer and saving counts as admin-confirmed.
  const item2 = page.locator("article", { has: page.getByText("Sample question 2?") });
  await item2.getByRole("radio").nth(1).check();
  await item2.getByRole("button", { name: "保存", exact: true }).click();
  await expect(item2.getByText("已确认")).toBeVisible();

  // Saving without touching the answer keeps it as an AI suggestion.
  const item3 = page.locator("article", { has: page.getByText("Sample question 3?") });
  await item3.getByRole("button", { name: "保存", exact: true }).click();
  await expect(item3.getByRole("status")).toHaveText("已保存");
  await expect(item3.getByText("AI 建议 · 待确认")).toBeVisible();

  // Confirm everything that is still pending.
  const confirmButtons = page.locator("article", { hasText: "AI 建议 · 待确认" }).getByRole("button", { name: "保存并确认答案" });
  while ((await confirmButtons.count()) > 0) {
    await confirmButtons.first().click();
    await expect(page.getByRole("status").filter({ hasText: "已保存并确认答案" }).first()).toBeVisible();
  }
  await expect(page.getByText("待确认 0")).toBeVisible();

  await expect(publish).toBeEnabled();
  await publish.click();
  await expect(page.getByText("已发布的试卷为只读")).toBeVisible();
  await expect(item2.getByRole("radio").first()).toBeDisabled();

  await page.getByRole("button", { name: "取消发布" }).click();
  await expect(publish).toBeVisible();
});
