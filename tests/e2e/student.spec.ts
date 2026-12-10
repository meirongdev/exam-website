import { expect, test, type Page } from "@playwright/test";
import { E2E_LOCKED_STUDENT, E2E_PASSWORD, E2E_STUDENT } from "../../playwright.config";

async function login(page: Page) {
  await page.goto("/");
  await expect(page).toHaveURL(/\/login$/);
  await page.getByLabel("用户名").fill(E2E_STUDENT.username);
  await page.getByLabel("密码").fill(E2E_STUDENT.password);
  await page.getByRole("button", { name: "登录" }).click();
  await expect(page.getByRole("heading", { name: "选择试卷" })).toBeVisible();
}

async function waitSaved(page: Page) {
  await expect(page.getByText("已自动保存")).toBeVisible();
}

test("wrong student password is rejected", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("用户名").fill(E2E_STUDENT.username);
  await page.getByLabel("密码").fill("nope");
  await page.getByRole("button", { name: "登录" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "用户名或密码错误" })).toBeVisible();
});

test("exam: autosave survives reload, review before submit, scored result, retry wrong in practice", async ({ page }) => {
  await login(page);
  // Only published papers are listed.
  await expect(page.getByText("E2E Sample Test")).toHaveCount(0);
  await page.getByRole("link", { name: /E2E Student Test/ }).click();
  await page.getByRole("button", { name: "开始" }).click();

  await expect(page.getByRole("timer")).toBeVisible();

  // Part 1: the notice picture is served to the student.
  const img = page.locator("#part-top img").first();
  await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth)).toBeGreaterThan(0);

  const q1 = page.locator("fieldset:visible", { hasText: "(1)" });
  await q1.getByRole("radio", { name: /B\s*banana/ }).check();
  await waitSaved(page);
  const q2 = page.locator("fieldset:visible", { hasText: "(2)" });
  await q2.getByRole("radio", { name: /C\s*cherry/ }).check();
  await q2.getByRole("button", { name: /标记 第 2 题/ }).click();
  await waitSaved(page);

  // Part 2: inline gaps.
  await page.getByRole("button", { name: "Part 2", exact: true }).click();
  await page.getByLabel("第 4 题", { exact: true }).selectOption("A");
  // Typed key by key: the gap must keep focus while the player re-renders.
  await page.getByLabel("第 5 题", { exact: true }).pressSequentially("Eat", { delay: 30 });
  await expect(page.getByLabel("第 5 题", { exact: true })).toBeFocused();
  await waitSaved(page);

  // Reload: everything is still there.
  await page.reload();
  await expect(page.locator("fieldset:visible", { hasText: "(1)" }).getByRole("radio", { name: /B\s*banana/ })).toBeChecked();
  await page.getByRole("button", { name: "Part 2", exact: true }).click();
  await expect(page.getByLabel("第 5 题", { exact: true })).toHaveValue("Eat");

  // Review lists unanswered (3, 6) and flagged (2).
  await page.getByRole("button", { name: "交卷", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("未作答（2）：3、6");
  await expect(dialog).toContainText("已标记（1）：2");
  await dialog.getByRole("button", { name: "确认交卷" }).click();

  // Result: 1 (Q1) + 1 (Q4) + 1 (Q5 "Eat" ≡ "eat") = 3. The writing task was left blank: it scores 0 out of its default 15.
  await expect(page).toHaveURL(/\/result$/);
  await expect(page.getByText("/ 20")).toBeVisible();
  await expect(page.locator("p.text-4xl:visible")).toContainText("3");
  const r2 = page.locator("article:visible", { hasText: "(2)" });
  await expect(r2).toContainText("✗ 错误");
  await expect(r2).toContainText("正确答案：B  banana");
  await expect(page.locator("article:visible", { hasText: "(1)" })).toContainText("解析：Bananas are yellow.");

  // Retry wrong → practice with only Q2 and Q3.
  await page.getByRole("button", { name: "只重做错题" }).click();
  await expect(page.getByText("错题重做")).toBeVisible();
  await expect(page.locator("fieldset:visible")).toHaveCount(2);
  await page.locator("fieldset:visible", { hasText: "(2)" }).getByRole("radio", { name: /B\s*banana/ }).check();
  await page.locator("fieldset:visible", { hasText: "(3)" }).getByRole("radio", { name: /A\s*apple/ }).check();
  await waitSaved(page);
  await page.getByRole("button", { name: "检查本部分答案" }).click();
  await expect(page.locator("fieldset:visible", { hasText: "(2)" })).toContainText("✓ 正确");
  await expect(page.locator("fieldset:visible", { hasText: "(3)" })).toContainText("正确答案：B  banana");
  // Checked items are locked.
  await expect(page.locator("fieldset:visible", { hasText: "(3)" }).getByRole("radio").first()).toBeDisabled();

  await page.getByRole("button", { name: "交卷", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "确认交卷" }).click();
  await expect(page.locator("p.text-4xl:visible")).toContainText("1");
  await expect(page.getByText("/ 2", { exact: true })).toBeVisible(); // exact: the earlier "/ 20" page stays in the DOM
});

test("practice can be limited to chosen parts", async ({ page }) => {
  await login(page);
  await page.getByRole("link", { name: /E2E Student Test/ }).click();
  await page.getByRole("radio", { name: /练习模式/ }).check();
  await page.getByRole("checkbox", { name: /Part 1/ }).uncheck();
  await page.getByRole("checkbox", { name: /Part 3/ }).uncheck();
  await page.getByRole("button", { name: "开始" }).click();
  await expect(page.getByRole("heading", { name: "Part 2" })).toBeVisible();
  await expect(page.getByRole("timer")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Part \d$/ })).toHaveCount(1);
});

test("exam player: split view, question navigator states, next-question arrows and overview", async ({ page }) => {
  await login(page);
  await page.getByRole("link", { name: /E2E Student Test/ }).click();
  await page.getByRole("button", { name: "开始" }).click();
  await expect(page.getByRole("timer")).toBeVisible();

  // Part 1 has a reading text: it sits in its own pane next to the questions, with a resizable divider.
  const passage = page.getByRole("region", { name: "阅读材料" });
  const questions = page.getByRole("region", { name: "题目" });
  await expect(passage).toContainText("Fruit at the market");
  await expect(questions.locator("fieldset")).toHaveCount(3);
  const divider = page.getByRole("separator", { name: "拖动调整左右两栏宽度" });
  await expect(divider).toHaveAttribute("aria-valuenow", "50");
  await divider.focus();
  await page.keyboard.press("ArrowRight");
  await expect(divider).toHaveAttribute("aria-valuenow", "55");
  const [pBox, qBox] = [await passage.boundingBox(), await questions.boundingBox()];
  expect(pBox!.x + pBox!.width).toBeLessThanOrEqual(qBox!.x);

  // Navigator: answered and flagged states are exposed, not only coloured.
  const nav = page.getByRole("navigation", { name: "题目导航" });
  await page.locator("fieldset:visible", { hasText: "(1)" }).getByRole("radio", { name: /A\s*apple/ }).check();
  await page.locator("fieldset:visible", { hasText: "(3)" }).getByRole("button", { name: /标记 第 3 题/ }).click();
  await waitSaved(page);
  await expect(nav.getByRole("button", { name: /^第 1 题，已作答/ })).toHaveAttribute("data-answered", "true");
  await expect(nav.getByRole("button", { name: /^第 3 题，未作答，已标记/ })).toHaveAttribute("data-flagged", "true");

  // Next-question arrows walk through every question and cross into the next part.
  await nav.getByRole("button", { name: /^第 3 题/ }).click();
  await expect(nav.getByRole("button", { name: /^第 3 题.*当前题/ })).toBeVisible();
  await page.getByRole("button", { name: "下一题" }).click();
  await expect(page.getByRole("heading", { name: "Part 2" })).toBeVisible();
  await expect(nav.getByRole("button", { name: /^第 4 题.*当前题/ })).toBeVisible();
  await expect(page.getByLabel("第 4 题", { exact: true })).toBeFocused();
  await page.getByRole("button", { name: "上一题" }).click();
  await expect(page.getByRole("heading", { name: "Part 1" })).toBeVisible();

  // Overview before submit: every question as a tile; clicking one goes back to it.
  await page.getByRole("button", { name: "交卷", exact: true }).click();
  const overview = page.getByRole("dialog", { name: "交卷前检查" });
  await expect(overview).toContainText("未作答（5）：2、3、4、5、6");
  await expect(overview).toContainText("已标记（1）：3");
  await expect(overview.getByRole("button", { name: /^第 \d 题/ })).toHaveCount(6);
  await overview.getByRole("button", { name: /^第 5 题/ }).click();
  await expect(overview).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Part 2" })).toBeVisible();
  await expect(page.getByLabel("第 5 题", { exact: true })).toBeFocused();
});

test("exam player on a phone: panes stack and the reading text can be collapsed", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  await login(page);
  await page.getByRole("link", { name: /E2E Student Test/ }).click();
  await page.getByRole("radio", { name: /练习模式/ }).check();
  await page.getByRole("button", { name: "开始" }).click();
  await expect(page.getByRole("heading", { name: "Part 1" })).toBeVisible();

  await expect(page.getByRole("separator")).toBeHidden();
  const passage = page.getByRole("region", { name: "阅读材料" });
  await expect(passage.getByText("Fruit at the market")).toBeVisible();
  await passage.getByRole("button", { name: "收起阅读材料" }).click();
  await expect(passage.getByText("Fruit at the market")).toBeHidden();
  await passage.getByRole("button", { name: "展开阅读材料" }).click();
  await expect(passage.getByText("Fruit at the market")).toBeVisible();
  await context.close();
});

test("students cannot see full scans, admin pages, or other content", async ({ page }) => {
  await login(page);
  const scan = await page.request.get("/api/assets/tests/e2e-student/pages/p1.png");
  expect(scan.status()).toBe(401);
  const draftCrop = await page.request.get("/api/assets/tests/e2e-sample/crops/whatever.png");
  expect(draftCrop.status()).toBe(401);
  await page.goto("/admin");
  await expect(page).toHaveURL(/\/admin\/login/);
});

test("assets are cached privately and revalidated by ETag, and a stranger never gets a 304", async ({ page, playwright, baseURL }) => {
  await login(page);
  await page.getByRole("link", { name: /E2E Student Test/ }).click();
  await page.getByRole("button", { name: "开始" }).click();
  const src = await page.locator("#part-top img").first().getAttribute("src");
  expect(src).toMatch(/^\/api\/assets\/tests\/e2e-student\/crops\//);

  const first = await page.request.get(src!);
  expect(first.status()).toBe(200);
  // `private`: a shared cache (Cloudflare's edge, a proxy) must never keep a copy of exam material.
  expect(first.headers()["cache-control"]).toMatch(/\bprivate\b/);
  expect(first.headers()["cache-control"]).not.toMatch(/\bpublic\b|s-maxage/);
  const etag = first.headers()["etag"];
  expect(etag).toBeTruthy();

  const revalidated = await page.request.get(src!, { headers: { "If-None-Match": etag } });
  expect(revalidated.status()).toBe(304);
  expect(await revalidated.body()).toHaveLength(0);
  expect((await page.request.get(src!, { headers: { "If-None-Match": '"something-else"' } })).status()).toBe(200);

  // Not logged in: the validator must not be honoured, so it cannot be used to probe for content.
  const stranger = await playwright.request.newContext({ baseURL });
  expect((await stranger.get(src!, { headers: { "If-None-Match": etag } })).status()).toBe(401);
  expect((await stranger.get(src!)).status()).toBe(401);
  await stranger.dispose();
});

test("answers that could not be saved survive a reload and are sent once the connection is back", async ({ page }) => {
  await login(page);
  await page.getByRole("link", { name: /E2E Student Test/ }).click();
  await page.getByRole("radio", { name: /练习模式/ }).check();
  await page.getByRole("checkbox", { name: /Part 1/ }).uncheck();
  await page.getByRole("checkbox", { name: /Part 3/ }).uncheck();
  await page.getByRole("button", { name: "开始" }).click();
  await expect(page.getByRole("heading", { name: "Part 2" })).toBeVisible();
  const attemptUrl = page.url();

  // Server actions are POSTs carrying a Next-Action header; make them all fail like a dead connection.
  const isAction = (r: { method(): string; headers(): Record<string, string> }) => r.method() === "POST" && "next-action" in r.headers();
  await page.route("**/*", (route) => (isAction(route.request()) ? route.abort("connectionfailed") : route.continue()));
  const gap = page.getByLabel("第 5 题", { exact: true });
  await gap.fill("France");
  await expect(page.getByText("保存失败，正在重试")).toBeVisible();
  await page.evaluate(() => (window.onbeforeunload = null));
  await page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});

  // Still offline after the reload: the answer comes back from the browser, not from the server.
  await expect(page.getByLabel("第 5 题", { exact: true })).toHaveValue("France");

  // Connection restored: the page sends it on the next reload.
  await page.unroute("**/*");
  await page.goto(attemptUrl);
  await expect(page.getByLabel("第 5 题", { exact: true })).toHaveValue("France");
  await waitSaved(page);
  expect(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("exam:pending:")))).toEqual([]);

  // And it really is on the server now: wipe local storage and reload.
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await expect(page.getByLabel("第 5 题", { exact: true })).toHaveValue("France");
});

test("a student is locked out after repeated wrong passwords until the admin unlocks them", async ({ page, browser }) => {
  const tryLogin = async (password: string) => {
    await page.goto("/login");
    await page.getByLabel("用户名").fill(E2E_LOCKED_STUDENT.username);
    await page.getByLabel("密码").fill(password);
    await page.getByRole("button", { name: "登录" }).click();
  };
  for (let i = 0; i < 4; i++) {
    await tryLogin("wrong");
    await expect(page.getByRole("alert").filter({ hasText: "用户名或密码错误" })).toBeVisible();
  }
  await tryLogin("wrong"); // the fifth
  await expect(page.getByRole("alert").filter({ hasText: "暂时锁定" })).toBeVisible();
  // The right password is refused too while locked.
  await tryLogin(E2E_LOCKED_STUDENT.password);
  await expect(page.getByRole("alert").filter({ hasText: "暂时锁定" })).toBeVisible();

  // The admin sees the lock and lifts it.
  const adminPage = await (await browser.newContext()).newPage();
  await adminPage.goto("/admin/login");
  await adminPage.getByLabel("密码").fill(E2E_PASSWORD);
  await adminPage.getByRole("button", { name: "登录" }).click();
  await expect(adminPage).toHaveURL(/\/admin$/);
  await adminPage.goto("/admin/students");
  const row = adminPage.getByRole("row", { name: /e2e-locked/ });
  await expect(row.getByText("已锁定")).toBeVisible();
  await row.getByRole("button", { name: "解除锁定" }).click();
  await expect(row.getByText("已解除锁定")).toBeVisible();

  await tryLogin(E2E_LOCKED_STUDENT.password);
  await expect(page.getByRole("heading", { name: "选择试卷" })).toBeVisible();
});
