import { expect, test, request as pwRequest, type Page } from "@playwright/test";
import { E2E_PASSWORD } from "../../playwright.config";

// One story, in order: the admin checks the audio that was linked and publishes, then a student plays it.
test.describe.configure({ mode: "serial" });

async function adminLogin(page: Page) {
  await page.goto("/admin");
  await expect(page).toHaveURL(/\/admin\/login/);
  await page.getByLabel("密码").fill(E2E_PASSWORD);
  await page.getByRole("button", { name: "登录" }).click();
  await expect(page).toHaveURL(/\/admin$/);
}

async function studentLogin(page: Page) {
  await page.goto("/login");
  await page.getByLabel("用户名").fill("e2e-listener");
  await page.getByLabel("密码").fill("listen-pass");
  await page.getByRole("button", { name: "登录" }).click();
  await expect(page.getByRole("heading", { name: "选择试卷" })).toBeVisible();
}

test("admin hears each linked recording, then publishes the listening paper", async ({ page }) => {
  await adminLogin(page);
  await page.getByRole("link", { name: /E2E Audio Test/ }).click();
  await expect(page.getByRole("heading", { name: "E2E Audio Test" })).toBeVisible();

  // Every Part shows its recording and how often an exam may play it; nothing says "not linked".
  await expect(page.getByText(/听力录音 · 考试模式可播/)).toHaveCount(5);
  await expect(page.getByText("未关联音频")).toHaveCount(0);
  await expect(page.getByText("考试模式可播 2 次")).toHaveCount(1);
  await expect(page.getByText("考试模式可播 1 次")).toHaveCount(4);
  const players = page.locator("audio[controls]");
  await expect(players).toHaveCount(5);

  // The recording is served to the admin through the authenticated asset route, as a whole file.
  const src = await players.first().getAttribute("src");
  const whole = await page.request.get(src!);
  expect(whole.status()).toBe(200);
  expect(whole.headers()["content-type"]).toBe("audio/mpeg");
  expect(whole.headers()["accept-ranges"]).toBe("bytes");

  const publish = page.getByRole("button", { name: "发布", exact: true });
  await expect(publish).toBeEnabled();
  await publish.click();
  await expect(page.getByText("已发布的试卷为只读")).toBeVisible();
});

test("a recording is served in slices, cached for good, and only to someone logged in", async ({ page, baseURL }) => {
  await studentLogin(page);
  await page.getByRole("link", { name: /E2E Audio Test/ }).click();
  await page.getByRole("button", { name: "开始" }).click();
  const src = await page.locator("audio").first().getAttribute("src");
  expect(src).toMatch(/^\/api\/assets\/tests\/e2e-audio\/audio\/listening-part1-[0-9a-f]{12}\.mp3$/);

  const full = await page.request.get(src!);
  expect(full.status()).toBe(200);
  const size = (await full.body()).length;
  // The name carries a hash of the bytes, so the browser may keep it for good; still private.
  expect(full.headers()["cache-control"]).toBe("private, max-age=31536000, immutable");

  const head = await page.request.get(src!, { headers: { Range: "bytes=0-1" } });
  expect(head.status()).toBe(206);
  expect(head.headers()["content-range"]).toBe(`bytes 0-1/${size}`);
  expect((await head.body()).length).toBe(2);
  const tail = await page.request.get(src!, { headers: { Range: "bytes=-10" } });
  expect(tail.status()).toBe(206);
  expect((await tail.body()).equals((await full.body()).subarray(size - 10))).toBe(true);
  const past = await page.request.get(src!, { headers: { Range: `bytes=${size}-` } });
  expect(past.status()).toBe(416);
  expect(past.headers()["content-range"]).toBe(`bytes */${size}`);

  // Nobody gets a slice, a 304 or a 416 without logging in first.
  const anonymous = await pwRequest.newContext({ baseURL });
  const anonymousHeaders: Record<string, string>[] = [{ Range: "bytes=0-1" }, { Range: `bytes=${size}-` }, { "If-None-Match": full.headers()["etag"] ?? '"x"' }, {}];
  for (const headers of anonymousHeaders) {
    expect((await anonymous.get(src!, { headers })).status()).toBe(401);
  }
  await anonymous.dispose();
});

test("exam: one button, plays counted when they end, kept across a reload and a Part switch", async ({ page }) => {
  await studentLogin(page);
  await page.getByRole("link", { name: /E2E Audio Test/ }).click();
  await page.getByRole("button", { name: "开始" }).click();
  await expect(page.getByRole("timer")).toBeVisible();

  // Exam mode: a button, not the browser's controls.
  await expect(page.locator("audio[controls]")).toHaveCount(0);
  const play = page.getByRole("button", { name: /播放录音|录音播放中|录音已播放完/ }).locator("visible=true");
  await expect(play).toHaveText(/播放录音（剩余 1 次）/);

  // Part 1 may be played once: when it ends the button is spent, and a reload does not give it back.
  await play.click();
  await expect(play).toHaveText(/录音播放中/);
  await expect(play).toHaveText(/录音已播放完/, { timeout: 15_000 });
  await expect(play).toBeDisabled();
  await page.reload();
  await expect(page.getByRole("button", { name: /录音已播放完/ }).locator("visible=true")).toBeDisabled();

  // Part 2 may be played twice: one play leaves one.
  await page.getByRole("button", { name: "Part 2", exact: true }).click();
  await expect(play).toHaveText(/播放录音（剩余 2 次）/);
  await play.click();
  await expect(play).toHaveText(/播放录音（剩余 1 次）/, { timeout: 15_000 });
  await expect(play).toBeEnabled();

  // Part 3 is long: leave it while it plays. It keeps playing, and the Part 4 button is its own.
  await page.getByRole("button", { name: "Part 3", exact: true }).click();
  await play.click();
  await expect(play).toHaveText(/录音播放中/);
  await page.getByRole("button", { name: "Part 4", exact: true }).click();
  await expect(play).toHaveText(/播放录音（剩余 1 次）/);
  const part3Playing = await page.locator("audio").evaluateAll((els) => (els as HTMLAudioElement[]).filter((a) => !a.paused).length);
  expect(part3Playing).toBe(1);

  // Starting Part 4 stops Part 3, which was cut off and so did not use its play up.
  await play.click();
  await expect(play).toHaveText(/录音已播放完/, { timeout: 15_000 });
  await page.getByRole("button", { name: "Part 3", exact: true }).click();
  await expect(play).toHaveText(/播放录音（剩余 1 次）/);
  await expect(play).toBeEnabled();
});

test("practice: the browser's own controls, no limit, and live playback speed persists", async ({ page }) => {
  await studentLogin(page);
  await page.getByRole("link", { name: /E2E Audio Test/ }).click();
  await page.getByRole("radio", { name: /练习模式/ }).check();
  await page.getByRole("button", { name: "开始" }).click();
  const visibleAudio = page.locator("audio[controls]:visible");
  await expect(visibleAudio).toHaveCount(1);
  await expect(page.getByRole("button", { name: /播放录音/ })).toHaveCount(0);

  // Playback speed buttons adjust playbackRate immediately and persist across reload.
  await page.getByRole("button", { name: "1.25x" }).locator("visible=true").click();
  expect(await visibleAudio.evaluate((el) => (el as HTMLAudioElement).playbackRate)).toBe(1.25);
  await page.reload();
  await expect(page.getByRole("button", { name: "1.25x" }).locator("visible=true")).toHaveAttribute("aria-pressed", "true");
  expect(await page.locator("audio[controls]:visible").evaluate((el) => (el as HTMLAudioElement).playbackRate)).toBe(1.25);
});

test("anti-cheat: dictation & transcript are blocked during an open exam", async ({ page }) => {
  // e2e-listener still has an open exam attempt on E2E Audio Test from the earlier tests.
  await studentLogin(page);
  await page.getByRole("link", { name: /E2E Audio Test/ }).click();
  await expect(page.getByText(/当前有未交卷的考试/)).toBeVisible();
  const paperUrl = page.url();
  await page.goto(`${paperUrl}/dictation`);
  await expect(page.getByText(/正在进行的考试/)).toBeVisible();
});

test("listening book shelf, speed in exam mode, dictation grading, retry wrong, and Section 3 review", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("用户名").fill("e2e-dictation");
  await page.getByLabel("密码").fill("dict-pass");
  await page.getByRole("button", { name: "登录" }).click();
  await expect(page.getByRole("heading", { name: "选择试卷" })).toBeVisible();

  // Homepage shelf tab shows the listening book entry with label and study badge.
  await page.getByRole("tab", { name: /听力专项/ }).click();
  await expect(page.getByText("Part 1 · Test 1")).toBeVisible();
  await expect(page.getByText("含精听")).toBeVisible();
  await page.getByRole("link", { name: /E2E Audio Test/ }).click();

  // Enter Section 2 dictation workspace.
  await page.getByRole("link", { name: "进入精听听写" }).click();
  await expect(page.getByRole("tab", { name: /精听听写/ })).toHaveAttribute("aria-selected", "true");

  // Fill 1 right blank, 1 wrong blank, submit -> server grades 1/2 and shows expected spelling.
  await page.getByLabel("Part 1 第 1 空").fill("museum");
  await page.getByLabel("Part 1 第 2 空").fill("monday");
  await page.getByRole("button", { name: "提交本部分听写" }).click();
  await expect(page.getByText(/Part 1 精听得分：1 \/ 2/)).toBeVisible();
  await expect(page.getByText("✗ Friday")).toBeVisible();

  // Retry wrong blanks preserves the right blank and clears only the wrong one.
  await page.getByRole("button", { name: "只重填错空" }).click();
  await expect(page.getByLabel("Part 1 第 1 空")).toHaveValue("museum");
  await expect(page.getByLabel("Part 1 第 2 空")).toHaveValue("");
  await page.getByLabel("Part 1 第 2 空").fill("friday");
  await page.getByRole("button", { name: "提交本部分听写" }).click();
  await expect(page.getByText(/Part 1 精听得分：2 \/ 2（100%）/)).toBeVisible();

  // Switch to Section 3 review tab: highlighted transcript + vocab self-test masking.
  await page.getByRole("tab", { name: /原文与重点词/ }).click();
  await expect(page.getByText("博物馆")).toBeVisible();
  await page.getByRole("button", { name: "遮住中文" }).click();
  await expect(page.getByText("博物馆")).toHaveCount(0);
  await page.getByRole("button", { name: "点此查看中文" }).first().click();
  await expect(page.getByText("博物馆")).toBeVisible();

  // Exam mode also allows adjusting playback speed, and submitting shows Section 3 on the result page.
  await page.getByRole("link", { name: /返回 E2E Audio Test/ }).click();
  await page.getByRole("button", { name: "开始" }).click();
  await page.getByRole("button", { name: "0.85x" }).locator("visible=true").click();
  const examRate = await page.locator("audio").first().evaluate((el) => (el as HTMLAudioElement).playbackRate);
  expect(examRate).toBe(0.85);
  await page.getByRole("button", { name: "交卷" }).click();
  await page.getByRole("button", { name: "确认交卷" }).click();
  await expect(page.getByRole("heading", { name: "听力原文与重点词汇" })).toBeVisible();
});
