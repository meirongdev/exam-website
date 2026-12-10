import { expect, test, type Page } from "@playwright/test";
import { E2E_PASSWORD } from "../../playwright.config";

async function adminLogin(page: Page) {
  await page.goto("/admin/login");
  await page.getByLabel("密码").fill(E2E_PASSWORD);
  await page.getByRole("button", { name: "登录" }).click();
  await expect(page).toHaveURL(/\/admin$/);
}

const DRAFT = "整体写得不错，邀请很清楚。注意第一句的动词要用 go。";

test("the AI draft is the admin's to review: students see nothing of it until the admin saves a mark", async ({ page, browser }) => {
  await adminLogin(page);

  // The paper list says some of the waiting writing already has a draft.
  const paperLink = page.locator("li:visible", { hasText: "E2E Student Test" });
  await expect(paperLink).toContainText(/份已有 AI 草稿/);
  await paperLink.getByRole("link", { name: /成绩 · Reading & Writing/ }).click();
  await page.getByRole("row", { name: /e2e-draft/ }).getByRole("link", { name: /去批改/ }).click();
  await expect(page).toHaveURL(/\/admin\/attempts\/\d+$/);
  const attemptUrl = page.url();

  // The draft is there, labelled as the admin's alone, with what the model found.
  const panel = page.getByRole("region", { name: "AI 草稿" });
  await expect(panel).toContainText("只有你看得到");
  await expect(panel).toContainText("建议分 11/15");
  await expect(panel).toContainText("内容 4/5 · 逻辑 3/5 · 拼写语法 4/5");
  await expect(panel).toContainText(DRAFT);
  await expect(panel).toContainText("I goes → I go");

  // A student sees none of it: the answer is still waiting for the teacher.
  const ctx = await browser.newContext({ baseURL: new URL(attemptUrl).origin });
  const student = await ctx.newPage();
  await student.goto("/login");
  await student.getByLabel("用户名").fill("e2e-draft");
  await student.getByLabel("密码").fill("draft-pass");
  await student.getByRole("button", { name: "登录" }).click();
  await expect(student.getByRole("heading", { name: "选择试卷" })).toBeVisible();
  const resultUrl = `/attempts/${attemptUrl.split("/").pop()}/result`;
  await student.goto(resultUrl);
  await expect(student.getByText(/待老师批改/).first()).toBeVisible();
  await expect(student.locator("body")).not.toContainText("整体写得不错");
  await expect(student.locator("body")).not.toContainText("建议分");

  // Applying only fills the form; nothing is saved.
  await panel.getByRole("button", { name: "套用到表单" }).click();
  await expect(page.locator('input[name="score"]:visible')).toHaveValue("11");
  await expect(page.locator('textarea[name="feedback"]:visible')).toHaveValue(DRAFT);
  await student.reload();
  await expect(student.locator("body")).not.toContainText("整体写得不错");

  // The teacher edits the comment and saves: that, not the draft, is what the student gets.
  await page.locator('textarea[name="feedback"]:visible').fill(`${DRAFT} 继续加油！`);
  await page.getByRole("button", { name: /(保存|更新)批改/ }).click();
  await expect(page.getByRole("status").filter({ hasText: "已保存 11/15" })).toBeVisible();
  await student.reload();
  await expect(student.getByText("老师评语：")).toBeVisible();
  await expect(student.getByText("继续加油！")).toBeVisible();

  // Once marked, the draft stays as a comparison and cannot be applied any more.
  await page.reload();
  await expect(panel).toContainText("这份草稿只供对照");
  await expect(panel.getByRole("button", { name: "套用到表单" })).toHaveCount(0);
  await ctx.close();
});
