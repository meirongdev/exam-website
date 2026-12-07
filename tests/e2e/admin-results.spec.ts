import { expect, test, type Page } from "@playwright/test";
import { E2E_PASSWORD, E2E_STUDENT } from "../../playwright.config";

async function adminLogin(page: Page) {
  await page.goto("/admin/login");
  await page.getByLabel("密码").fill(E2E_PASSWORD);
  await page.getByRole("button", { name: "登录" }).click();
  await expect(page).toHaveURL(/\/admin$/);
}

test("admin sees every student's result on a paper and opens one attempt", async ({ page }) => {
  await adminLogin(page);

  // The paper list links to the results of published papers only.
  const row = page.locator("li:visible", { hasText: "E2E Student Test" });
  await row.getByRole("link", { name: /成绩 · Reading & Writing/ }).click();
  await expect(page.getByRole("heading", { name: /E2E Student Test · Reading & Writing/ })).toBeVisible();
  await expect(page.locator("li:visible", { hasText: "E2E Sample Test" })).toHaveCount(0);

  // The student who handed in is scored; the one who did nothing is still listed.
  const reporter = page.getByRole("row", { name: /e2e-report/ });
  await expect(reporter).toContainText("3/5");
  await expect(reporter).toContainText("60%");
  await expect(page.getByRole("row", { name: /e2e-idle/ })).toContainText("未作答");

  // Drill down: the student's answers next to the key.
  await reporter.getByRole("link", { name: /查看/ }).click();
  await expect(page).toHaveURL(/\/admin\/attempts\/\d+$/);
  await expect(page.getByRole("heading", { name: /小报/ })).toBeVisible();
  await expect(page.getByText("3 / 5")).toBeVisible();
  await expect(page.getByText(/学生答案：A\s+apple/)).toBeVisible(); // item 2: answered A, wrong
  await expect(page.getByText(/正确答案：B\s+banana/).first()).toBeVisible();
  // No retry buttons: the admin view is read-only.
  await expect(page.getByRole("button", { name: /重做/ })).toHaveCount(0);

  await page.getByRole("link", { name: /试卷成绩/ }).click();
  await expect(page).toHaveURL(/\/admin\/papers\/\d+\/results$/);
});

test("results pages are for the admin only", async ({ page, browser }) => {
  // Not logged in at all.
  await page.goto("/admin/papers/1/results");
  await expect(page).toHaveURL(/\/admin\/login$/);
  await page.goto("/admin/attempts/1");
  await expect(page).toHaveURL(/\/admin\/login$/);

  // A logged-in student is not an admin either.
  const ctx = await browser.newContext({ baseURL: page.url().split("/admin")[0] });
  const student = await ctx.newPage();
  await student.goto("/login");
  await student.getByLabel("用户名").fill(E2E_STUDENT.username);
  await student.getByLabel("密码").fill(E2E_STUDENT.password);
  await student.getByRole("button", { name: "登录" }).click();
  await expect(student.getByRole("heading", { name: "选择试卷" })).toBeVisible();
  await student.goto("/admin/papers/1/results");
  await expect(student).toHaveURL(/\/admin\/login$/);
  await student.goto("/admin/attempts/1");
  await expect(student).toHaveURL(/\/admin\/login$/);
  await ctx.close();
});
