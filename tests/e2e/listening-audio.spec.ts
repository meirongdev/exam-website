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

test("practice: the browser's own controls, no limit", async ({ page }) => {
  await studentLogin(page);
  await page.getByRole("link", { name: /E2E Audio Test/ }).click();
  await page.getByRole("radio", { name: /练习模式/ }).check();
  await page.getByRole("button", { name: "开始" }).click();
  await expect(page.locator("audio[controls]:visible")).toHaveCount(1);
  await expect(page.getByRole("button", { name: /播放录音/ })).toHaveCount(0);
});
