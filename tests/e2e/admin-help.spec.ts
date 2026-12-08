import { expect, test, type Page } from "@playwright/test";
import { E2E_PASSWORD, E2E_STUDENT } from "../../playwright.config";

async function adminLogin(page: Page) {
  await page.goto("/admin/login");
  await page.getByLabel("密码").fill(E2E_PASSWORD);
  await page.getByRole("button", { name: "登录" }).click();
  await expect(page).toHaveURL(/\/admin$/);
}

/** Opens the page's "这个页面怎么用" fold and returns it. */
async function openPageHelp(page: Page) {
  const fold = page.locator("details:visible", { has: page.locator("summary", { hasText: "这个页面怎么用" }) });
  await expect(fold).toHaveCount(1);
  await fold.locator("summary").click();
  await expect(fold).toHaveAttribute("open", "");
  return fold;
}

test("the manual is one click from the nav, and it always has the AI pre-marking section", async ({ page }) => {
  await adminLogin(page);
  await page.getByRole("navigation").getByRole("link", { name: "使用说明" }).click();
  await expect(page).toHaveURL(/\/admin\/help$/);
  await expect(page.getByRole("heading", { level: 1, name: "使用说明" })).toBeVisible();

  // Whether or not the feature is on, the section is there and says which it is.
  const section = page.locator("section#ai-marking:visible");
  await expect(section.getByRole("heading", { name: "AI 预批" })).toBeVisible();
  await expect(section.getByRole("status").first()).toContainText(/已启用|未启用/);
  await expect(section).toContainText("套用到表单");

  // The enabling steps are folded away for teachers, and open on request.
  const enable = section.locator("details", { has: page.locator("summary", { hasText: "怎么启用 / 关闭" }) });
  await expect(enable).not.toHaveAttribute("open", "");
  await enable.locator("summary").click();
  await expect(enable.getByText("LLM_BASE_URL").first()).toBeVisible();
  await expect(enable.getByText("AI_MARKING_CONCURRENCY")).toBeVisible();
  await expect(enable).toContainText("[ai-marking] worker started");

  // The contents link jumps to a section.
  await page.getByRole("navigation", { name: "目录" }).getByRole("link", { name: "常见问题" }).click();
  await expect(page).toHaveURL(/#faq$/);
});

test("every admin page has a folded 'how to use this page', and it links to the full manual", async ({ page }) => {
  await adminLogin(page);

  // 题库
  let fold = await openPageHelp(page);
  await expect(fold).toContainText("点试卷的标题");
  await fold.getByRole("link", { name: /完整说明/ }).click();
  await expect(page).toHaveURL(/\/admin\/help#page-library$/);
  await expect(page.locator("#page-library:visible")).toBeVisible();

  // 学生账号
  await page.getByRole("navigation").getByRole("link", { name: "学生", exact: true }).click();
  await expect(page).toHaveURL(/\/admin\/students$/);
  await expect(page.getByRole("heading", { level: 1, name: "学生账号" })).toBeVisible();
  fold = await openPageHelp(page);
  await expect(fold).toContainText("创建学生");
  await expect(fold).toContainText("解除锁定");
  await fold.getByRole("link", { name: /完整说明/ }).click();
  await expect(page).toHaveURL(/\/admin\/help#page-students$/);

  // 审核试卷
  await page.getByRole("navigation").getByRole("link", { name: "题库" }).click();
  await expect(page).toHaveURL(/\/admin$/);
  await page.getByRole("link", { name: /E2E Sample Test/ }).click();
  await expect(page).toHaveURL(/\/admin\/tests\/\d+/);
  await expect(page.getByRole("button", { name: "发布", exact: true })).toBeVisible();
  fold = await openPageHelp(page);
  await expect(fold).toContainText("保存并确认答案");

  // 试卷成绩 → 学生作答
  await page.getByRole("navigation").getByRole("link", { name: "题库" }).click();
  await expect(page).toHaveURL(/\/admin$/);
  await page.locator("li:visible", { hasText: "E2E Student Test" }).getByRole("link", { name: /成绩 · Reading & Writing/ }).click();
  await expect(page).toHaveURL(/\/admin\/papers\/\d+\/results$/);
  await expect(page.getByRole("heading", { level: 1, name: /E2E Student Test/ })).toBeVisible();
  fold = await openPageHelp(page);
  await expect(fold).toContainText("去批改");
  await page.getByRole("row", { name: /e2e-report/ }).getByRole("link", { name: /查看/ }).click();
  await expect(page).toHaveURL(/\/admin\/attempts\/\d+$/);
  await expect(page.getByRole("heading", { level: 1, name: /小报/ })).toBeVisible();
  fold = await openPageHelp(page);
  await expect(fold).toContainText("保存批改");
  await expect(fold).toContainText("AI 草稿");
});

test("the manual is for the admin only", async ({ page, browser }) => {
  await page.goto("/admin/help");
  await expect(page).toHaveURL(/\/admin\/login$/);

  // A logged-in student is not an admin either.
  const ctx = await browser.newContext({ baseURL: page.url().split("/admin")[0] });
  const student = await ctx.newPage();
  await student.goto("/login");
  await student.getByLabel("用户名").fill(E2E_STUDENT.username);
  await student.getByLabel("密码").fill(E2E_STUDENT.password);
  await student.getByRole("button", { name: "登录" }).click();
  await expect(student.getByRole("heading", { name: "选择试卷" })).toBeVisible();
  await student.goto("/admin/help");
  await expect(student).toHaveURL(/\/admin\/login$/);
  await ctx.close();
});
