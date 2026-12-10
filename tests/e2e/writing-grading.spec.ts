import { expect, test, type Page } from "@playwright/test";
import { E2E_PASSWORD } from "../../playwright.config";

async function adminLogin(page: Page) {
  await page.goto("/admin/login");
  await page.getByLabel("密码").fill(E2E_PASSWORD);
  await page.getByRole("button", { name: "登录" }).click();
  await expect(page).toHaveURL(/\/admin$/);
}

test("admin marks a writing answer, the total follows, and the student sees mark and comment", async ({ page, browser }) => {
  await adminLogin(page);

  // The paper list says there is writing to mark.
  const paperLink = page.locator("li:visible", { hasText: "E2E Student Test" }).getByRole("link", { name: /成绩 · Reading & Writing/ });
  await expect(paperLink).toContainText(/\d+ 份写作待批改/);
  await paperLink.click();

  // The results page flags it, and the row of the student who wrote something offers a way in.
  await expect(page.getByRole("status").filter({ hasText: "份作答的写作还没批改" })).toBeVisible();
  const row = page.getByRole("row", { name: /e2e-mark/ });
  await expect(row).toContainText("1/5"); // objective items only so far
  await expect(row).toContainText("写作待批改");
  await row.getByRole("link", { name: /去批改/ }).click();
  await expect(page).toHaveURL(/\/admin\/attempts\/\d+$/);
  const attemptUrl = page.url();

  // Until the writing is marked the score is the objective part only.
  await expect(page.getByText("1 / 5")).toBeVisible();
  await expect(page.getByText(/有 1 道写作题还在等老师批改/)).toBeVisible();
  await expect(page.getByText("Hi Tom, I like your new bike.")).toBeVisible();

  // Mark it: out of the default 15 (content, organisation, language: 5 each), with a comment.
  await expect(page.locator('input[name="score"]:visible')).toHaveAttribute("max", "15");
  await page.locator('input[name="score"]:visible').fill("12");
  await page.locator('textarea[name="feedback"]:visible').fill("Good email. Add a greeting.");
  await page.getByRole("button", { name: /(保存|更新)批改/ }).click();
  await expect(page.getByRole("status").filter({ hasText: "已保存 12/15，总分 13/20" })).toBeVisible();

  // The page now shows the total with the writing in it, and nothing is waiting any more.
  await expect(page.getByText("13 / 20")).toBeVisible();
  await expect(page.getByText(/还在等老师批改/)).toHaveCount(0);
  await page.reload();
  await expect(page.locator('input[name="score"]:visible')).toHaveValue("12");
  await expect(page.locator('textarea[name="feedback"]:visible')).toHaveValue("Good email. Add a greeting.");
  await expect(page.getByRole("button", { name: "更新批改" })).toBeVisible();

  // The student sees the mark and the comment, and cannot mark anything.
  const ctx = await browser.newContext({ baseURL: new URL(attemptUrl).origin });
  const student = await ctx.newPage();
  await student.goto("/login");
  await student.getByLabel("用户名").fill("e2e-mark");
  await student.getByLabel("密码").fill("mark-pass");
  await student.getByRole("button", { name: "登录" }).click();
  await expect(student.getByRole("heading", { name: "选择试卷" })).toBeVisible();
  const attemptId = attemptUrl.split("/").pop();
  await student.goto(`/attempts/${attemptId}/result`);
  await expect(student.getByText("13 / 20")).toBeVisible();
  await expect(student.getByText("老师评语：")).toBeVisible();
  await expect(student.getByText("Good email. Add a greeting.")).toBeVisible();
  await expect(student.locator("article", { hasText: "Hi Tom" })).toContainText("12/15");
  await expect(student.locator('input[name="score"]')).toHaveCount(0);
  await expect(student.getByRole("button", { name: /(保存|更新)批改/ })).toHaveCount(0);
  await ctx.close();
});
