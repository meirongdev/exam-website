import { beforeEach, describe, expect, it } from "vitest";
import { createMemoryDb, type Db } from "@/db";
import { responses } from "@/db/schema";
import { eq } from "drizzle-orm";
import { insertTestDocument, loadTest, setPaperStatus, updateItem } from "@/content/repository";
import { TestDocument } from "@/schema/content";
import { getPaperContent } from "./paper-cache";
import { restrictStudentPaper, toStudentPaper } from "./view";
import {
  AttemptError,
  checkItems,
  DEADLINE_GRACE_MS,
  getAttemptResult,
  getAttemptState,
  getPaperOverview,
  listPublishedPapers,
  saveResponse,
  startAttempt,
  startRetry,
  studentCanReadAsset,
  submitAttempt,
} from "./service";
import { authenticateStudent, createStudent, DuplicateUsernameError, getActiveStudent, LOCK_MS, MAX_FAILED_LOGINS, setStudentDisabled, setStudentPassword, unlockStudent } from "./students";

const T0 = new Date("2026-12-06T10:00:00Z");
const at = (min: number) => new Date(T0.getTime() + min * 60_000);

/** Two-part synthetic paper: 3 choice items, 2 one-word gaps, 1 writing task. */
const doc = TestDocument.parse({
  slug: "sample",
  title: "Sample Test",
  source: { file: "s.pdf", pageCount: 1 },
  papers: [
    {
      kind: "reading_writing",
      durationMin: 60,
      parts: [
        {
          number: 1,
          instructions: "Choose.",
          sourcePages: [1],
          items: [1, 2, 3].map((n) => ({
            number: n,
            prompt: { type: "mcq", stem: `Q${n}?`, options: [{ key: "A", text: "apple" }, { key: "B", text: "banana" }, { key: "C", text: "cherry" }] },
            answer: { kind: "choice", correct: "B" },
            answerSource: "admin",
            explanation: n === 1 ? "Because bananas." : null,
          })),
        },
        {
          number: 2,
          instructions: "One word.",
          sourcePages: [1],
          stimulus: { kind: "text", title: null, body: "I grew {{4}} in {{5}}." },
          items: [
            { number: 4, prompt: { type: "cloze_text" }, answer: { kind: "text", accepted: ["up"], format: "word" }, answerSource: "admin" },
            { number: 5, prompt: { type: "cloze_text" }, answer: { kind: "text", accepted: ["France"], format: "word" }, answerSource: "admin" },
          ],
        },
        {
          number: 3,
          instructions: "Write.",
          sourcePages: [1],
          items: [{ number: 6, points: 0, prompt: { type: "writing", task: "Write an email.", minWords: 25 } }],
        },
      ],
    },
  ],
});

let db: Db;
let paperId: number;
let itemIds: number[];
let alice: number;
let bob: number;

beforeEach(async () => {
  db = await createMemoryDb();
  const testId = await insertTestDocument(db, doc, []);
  const t = (await loadTest(db, testId))!;
  paperId = t.papers[0].id;
  itemIds = t.papers[0].parts.flatMap((p) => p.items.map((i) => i.id));
  await setPaperStatus(db, paperId, "published");
  alice = await createStudent(db, { username: "Alice", displayName: "Alice", password: "secret1" });
  bob = await createStudent(db, { username: "bob", displayName: "Bob", password: "secret2" });
});

describe("students", () => {
  it("authenticates with a normalised username and rejects wrong or disabled logins", async () => {
    expect(await authenticateStudent(db, " ALICE ", "secret1", T0)).toEqual({ ok: true, id: alice });
    expect(await authenticateStudent(db, "alice", "wrong", T0)).toEqual({ ok: false, reason: "invalid" });
    expect(await authenticateStudent(db, "nobody", "secret1", T0)).toEqual({ ok: false, reason: "invalid" });
    await setStudentDisabled(db, alice, true);
    expect(await authenticateStudent(db, "alice", "secret1", T0)).toEqual({ ok: false, reason: "invalid" });
  });

  it("locks the account after repeated wrong passwords, even for the right one", async () => {
    for (let i = 1; i < MAX_FAILED_LOGINS; i++) {
      expect(await authenticateStudent(db, "alice", "wrong", T0)).toEqual({ ok: false, reason: "invalid" });
    }
    const locked = { ok: false, reason: "locked", until: new Date(T0.getTime() + LOCK_MS) };
    expect(await authenticateStudent(db, "alice", "wrong", T0)).toEqual(locked);
    expect(await authenticateStudent(db, "alice", "secret1", at(1))).toEqual(locked);
    // Other accounts are unaffected, and the lock expires by itself.
    expect(await authenticateStudent(db, "bob", "secret2", at(1))).toEqual({ ok: true, id: bob });
    expect(await authenticateStudent(db, "alice", "secret1", new Date(T0.getTime() + LOCK_MS))).toEqual({ ok: true, id: alice });
  });

  it("a successful login resets the failure count", async () => {
    for (let i = 1; i < MAX_FAILED_LOGINS; i++) await authenticateStudent(db, "alice", "wrong", T0);
    expect((await authenticateStudent(db, "alice", "secret1", T0)).ok).toBe(true);
    for (let i = 1; i < MAX_FAILED_LOGINS; i++) await authenticateStudent(db, "alice", "wrong", T0);
    expect((await authenticateStudent(db, "alice", "secret1", T0)).ok).toBe(true); // still not locked
  });

  it("parallel guesses cannot get past the limit", async () => {
    const results = await Promise.all(Array.from({ length: MAX_FAILED_LOGINS + 3 }, () => authenticateStudent(db, "alice", "wrong", T0)));
    expect(results.filter((r) => !r.ok && r.reason === "locked").length).toBeGreaterThanOrEqual(1);
    expect((await authenticateStudent(db, "alice", "secret1", at(1))).ok).toBe(false);
  });

  it("resetting the password or unlocking lifts the lock", async () => {
    for (let i = 0; i < MAX_FAILED_LOGINS; i++) await authenticateStudent(db, "alice", "wrong", T0);
    await unlockStudent(db, alice);
    expect((await authenticateStudent(db, "alice", "secret1", at(1))).ok).toBe(true);
    for (let i = 0; i < MAX_FAILED_LOGINS; i++) await authenticateStudent(db, "alice", "wrong", T0);
    await setStudentPassword(db, alice, "newpass1");
    expect(await authenticateStudent(db, "alice", "newpass1", at(1))).toEqual({ ok: true, id: alice });
  });
  it("rejects duplicate usernames, including under concurrent inserts", async () => {
    await expect(createStudent(db, { username: "alice", displayName: "A2", password: "secret3" })).rejects.toThrow("已存在");
    const results = await Promise.allSettled([
      createStudent(db, { username: "raceuser", displayName: "R1", password: "secret1" }),
      createStudent(db, { username: "raceuser", displayName: "R2", password: "secret2" }),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const rejected = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason).toBeInstanceOf(DuplicateUsernameError);
  });

  it("caches active student lookups and invalidates immediately when disabled or re-enabled", async () => {
    const first = await getActiveStudent(db, alice);
    expect(first).toEqual({ id: alice, username: "alice", displayName: "Alice" });
    expect(await getActiveStudent(db, alice)).toBe(first); // served from cache

    await setStudentDisabled(db, alice, true);
    expect(await getActiveStudent(db, alice)).toBeNull(); // logged out immediately

    await setStudentDisabled(db, alice, false);
    expect(await getActiveStudent(db, alice)).toEqual({ id: alice, username: "alice", displayName: "Alice" });
  });
});

describe("starting", () => {
  it("only published papers with confirmed answers can be started", async () => {
    await setPaperStatus(db, paperId, "draft");
    await expect(startAttempt(db, alice, { paperId, mode: "exam" }, T0)).rejects.toThrow("未发布");
    await setPaperStatus(db, paperId, "published");
    await updateItem(db, itemIds[0], { answerSource: "ai_suggested" });
    await expect(startAttempt(db, alice, { paperId, mode: "exam" }, T0)).rejects.toThrow("暂不可用");
  });

  it("practice can be limited to chosen parts; exam always covers the whole paper", async () => {
    const p = await startAttempt(db, alice, { paperId, mode: "practice", partNumbers: [2] }, T0);
    expect((await getAttemptState(db, alice, p, T0)).paper.parts.map((x) => x.number)).toEqual([2]);
    const e = await startAttempt(db, alice, { paperId, mode: "exam", partNumbers: [2] }, T0);
    const state = await getAttemptState(db, alice, e, T0);
    expect(state.paper.parts.map((x) => x.number)).toEqual([1, 2, 3]);
    expect(state.deadlineAt).toEqual(at(60));
  });

  it("the student view never contains answers", async () => {
    const id = await startAttempt(db, alice, { paperId, mode: "exam" }, T0);
    const json = JSON.stringify(await getAttemptState(db, alice, id, T0));
    expect(json).not.toContain('"answer"');
    expect(json).not.toContain("answerSource");
    expect(json).not.toContain("Because bananas");
    expect(json).not.toContain("France");
  });
});

describe("answering", () => {
  it("autosaves values and flags, and other students cannot touch the attempt", async () => {
    const id = await startAttempt(db, alice, { paperId, mode: "exam" }, T0);
    await saveResponse(db, alice, id, itemIds[0], { value: "B" }, at(1));
    await saveResponse(db, alice, id, itemIds[0], { flagged: true }, at(2));
    await saveResponse(db, alice, id, itemIds[3], { value: "up" }, at(3));
    const s = await getAttemptState(db, alice, id, at(4));
    expect(s.responses[itemIds[0]]).toMatchObject({ value: "B", flagged: true });
    expect(s.responses[itemIds[3]].value).toBe("up");

    await expect(getAttemptState(db, bob, id, at(4))).rejects.toBeInstanceOf(AttemptError);
    await expect(saveResponse(db, bob, id, itemIds[0], { value: "A" }, at(4))).rejects.toBeInstanceOf(AttemptError);
  });

  it("rejects items outside the attempt and saves after the deadline", async () => {
    const p = await startAttempt(db, alice, { paperId, mode: "practice", partNumbers: [1] }, T0);
    await expect(saveResponse(db, alice, p, itemIds[3], { value: "up" }, T0)).rejects.toThrow("范围");

    const e = await startAttempt(db, alice, { paperId, mode: "exam" }, T0);
    await saveResponse(db, alice, e, itemIds[0], { value: "B" }, new Date(at(60).getTime() + DEADLINE_GRACE_MS - 1));
    await expect(saveResponse(db, alice, e, itemIds[1], { value: "B" }, at(61))).rejects.toThrow("时间已到");
  });

  it("an expired exam is auto-submitted on load, stamped at its deadline", async () => {
    const e = await startAttempt(db, alice, { paperId, mode: "exam" }, T0);
    await saveResponse(db, alice, e, itemIds[0], { value: "B" }, at(5));
    const s = await getAttemptState(db, alice, e, at(90));
    expect(s.submitted).toBe(true);
    const r = await getAttemptResult(db, alice, e);
    expect(r.submittedAt).toEqual(at(60));
    expect(r.score).toBe(1);
  });

  it("practice checks grade and lock items; exams cannot be checked", async () => {
    const p = await startAttempt(db, alice, { paperId, mode: "practice" }, T0);
    await saveResponse(db, alice, p, itemIds[0], { value: "A" }, T0);
    await saveResponse(db, alice, p, itemIds[4], { value: "france" }, T0);
    const res = await checkItems(db, alice, p, [itemIds[0], itemIds[4]], at(1));
    expect(res[itemIds[0]]).toEqual({ status: "incorrect", correctAnswer: "B  banana", explanation: "Because bananas." });
    expect(res[itemIds[4]].status).toBe("correct");
    await expect(saveResponse(db, alice, p, itemIds[0], { value: "B" }, at(2))).rejects.toThrow("检查过");
    await saveResponse(db, alice, p, itemIds[0], { flagged: true }, at(2)); // flags still allowed
    expect((await getAttemptState(db, alice, p, at(3))).responses[itemIds[0]].checked?.status).toBe("incorrect");

    const e = await startAttempt(db, alice, { paperId, mode: "exam" }, T0);
    await expect(checkItems(db, alice, e, [itemIds[0]], at(1))).rejects.toThrow("考试模式");
  });
});

describe("submitting and results", () => {
  it("scores objective items, lists writing separately, and blocks further edits", async () => {
    const id = await startAttempt(db, alice, { paperId, mode: "exam" }, T0);
    await saveResponse(db, alice, id, itemIds[0], { value: "B" }, at(1)); // correct
    await saveResponse(db, alice, id, itemIds[1], { value: "C" }, at(1)); // wrong
    // item 3 unanswered
    await saveResponse(db, alice, id, itemIds[3], { value: " Up " }, at(1)); // correct after normalising
    await saveResponse(db, alice, id, itemIds[4], { value: "Spain" }, at(1)); // wrong
    await saveResponse(db, alice, id, itemIds[5], { value: "Dear Robbie, ..." }, at(1));
    await submitAttempt(db, alice, id, at(30));

    const r = await getAttemptResult(db, alice, id);
    expect(r).toMatchObject({ score: 2, max: 5, percent: 40, counts: { correct: 2, incorrect: 2, unanswered: 1, manual: 1 } });
    expect(r.parts).toEqual([{ number: 1, score: 1, max: 3 }, { number: 2, score: 1, max: 2 }, { number: 3, score: 0, max: 0 }]);
    expect(r.items[1]).toMatchObject({ yourAnswer: "C  cherry", correctAnswer: "B  banana", status: "incorrect" });
    await expect(saveResponse(db, alice, id, itemIds[0], { value: "A" }, at(31))).rejects.toThrow("已交卷");
    await expect(getAttemptResult(db, bob, id)).rejects.toBeInstanceOf(AttemptError);
  });

  it("results keep the answer key they were graded with after the admin edits the item", async () => {
    const e = await startAttempt(db, alice, { paperId, mode: "exam" }, T0);
    await saveResponse(db, alice, e, itemIds[0], { value: "B" }, at(1));
    await submitAttempt(db, alice, e, at(2));
    const p = await startAttempt(db, alice, { paperId, mode: "practice", partNumbers: [1] }, at(3));
    await saveResponse(db, alice, p, itemIds[0], { value: "A" }, at(3));
    await checkItems(db, alice, p, [itemIds[0]], at(4));

    // Admin unpublishes, changes the key and explanation of item 1, republishes.
    await setPaperStatus(db, paperId, "draft");
    await updateItem(db, itemIds[0], { answer: { kind: "choice", correct: "C" }, explanation: "Cherries, actually." });
    await setPaperStatus(db, paperId, "published");

    const r = await getAttemptResult(db, alice, e);
    expect(r.items[0]).toMatchObject({ status: "correct", score: 1, max: 1, correctAnswer: "B  banana", explanation: "Because bananas." });
    expect(r.score).toBe(1);
    const checked = (await getAttemptState(db, alice, p, at(5))).responses[itemIds[0]].checked;
    expect(checked).toEqual({ status: "incorrect", correctAnswer: "B  banana", explanation: "Because bananas." });

    // New attempts are graded against the new key.
    const e2 = await startAttempt(db, alice, { paperId, mode: "exam" }, at(10));
    await saveResponse(db, alice, e2, itemIds[0], { value: "C" }, at(11));
    await submitAttempt(db, alice, e2, at(12));
    expect((await getAttemptResult(db, alice, e2)).items[0]).toMatchObject({ status: "correct", correctAnswer: "C  cherry", explanation: "Cherries, actually." });
  });

  it("retry wrong creates a practice attempt with only incorrect and unanswered objective items", async () => {
    const id = await startAttempt(db, alice, { paperId, mode: "exam" }, T0);
    await saveResponse(db, alice, id, itemIds[0], { value: "B" }, at(1));
    await saveResponse(db, alice, id, itemIds[1], { value: "A" }, at(1));
    await saveResponse(db, alice, id, itemIds[3], { value: "up" }, at(1));
    await saveResponse(db, alice, id, itemIds[4], { value: "France" }, at(1));
    await submitAttempt(db, alice, id, at(10));

    const retry = await startRetry(db, alice, id, "wrong", at(11));
    const s = await getAttemptState(db, alice, retry, at(11));
    expect(s.mode).toBe("practice");
    expect(s.isRetry).toBe(true);
    expect(s.paper.parts.flatMap((p) => p.items.map((i) => i.number))).toEqual([2, 3]);

    const all = await startRetry(db, alice, id, "all", at(12));
    expect((await getAttemptState(db, alice, all, at(12))).mode).toBe("exam");
  });

  it("retry wrong with nothing wrong is refused", async () => {
    const id = await startAttempt(db, alice, { paperId, mode: "practice", partNumbers: [2] }, T0);
    await saveResponse(db, alice, id, itemIds[3], { value: "up" }, T0);
    await saveResponse(db, alice, id, itemIds[4], { value: "France" }, T0);
    await submitAttempt(db, alice, id, at(1));
    await expect(startRetry(db, alice, id, "wrong", at(2))).rejects.toThrow("没有错题");
  });

  it("tags AttemptError with machine-readable codes for unsubmitted and missing records", async () => {
    const id = await startAttempt(db, alice, { paperId, mode: "practice" }, T0);
    await expect(getAttemptResult(db, alice, id)).rejects.toMatchObject({ code: "not_submitted" });
    await expect(getAttemptResult(db, alice, 999999)).rejects.toMatchObject({ code: "not_found" });
  });
});

describe("one open exam per paper", () => {
  it("starting an exam again resumes the unfinished one with the same clock", async () => {
    const e = await startAttempt(db, alice, { paperId, mode: "exam" }, T0);
    expect(await startAttempt(db, alice, { paperId, mode: "exam" }, at(20))).toBe(e);
    expect((await getAttemptState(db, alice, e, at(20))).deadlineAt).toEqual(at(60));
    // Practice and other students are unaffected.
    expect(await startAttempt(db, alice, { paperId, mode: "practice" }, at(20))).not.toBe(e);
    expect(await startAttempt(db, bob, { paperId, mode: "exam" }, at(20))).not.toBe(e);
  });

  it("retry all of an exam joins the open exam instead of starting a second clock", async () => {
    const first = await startAttempt(db, alice, { paperId, mode: "exam" }, T0);
    await submitAttempt(db, alice, first, at(5));
    const open = await startAttempt(db, alice, { paperId, mode: "exam" }, at(6));
    expect(await startRetry(db, alice, first, "all", at(7))).toBe(open);
  });

  it("an expired open exam is submitted before a new one starts", async () => {
    const e = await startAttempt(db, alice, { paperId, mode: "exam" }, T0);
    await saveResponse(db, alice, e, itemIds[0], { value: "B" }, at(5));
    const next = await startAttempt(db, alice, { paperId, mode: "exam" }, at(90));
    expect(next).not.toBe(e);
    expect(await getAttemptResult(db, alice, e)).toMatchObject({ submittedAt: at(60), score: 1 });
  });

  it("concurrent starts end up in the same exam", async () => {
    const ids = await Promise.all([1, 2, 3].map(() => startAttempt(db, alice, { paperId, mode: "exam" }, T0)));
    expect(new Set(ids).size).toBe(1);
  });
});

describe("listing and assets", () => {
  it("lists published papers with progress", async () => {
    const id = await startAttempt(db, alice, { paperId, mode: "exam" }, T0);
    let list = await listPublishedPapers(db, alice);
    expect(list[0]).toMatchObject({ paperId, testTitle: "Sample Test", itemCount: 6, inProgressAttemptId: id, attempts: 0 });
    await saveResponse(db, alice, id, itemIds[0], { value: "B" }, at(1));
    await submitAttempt(db, alice, id, at(2));
    list = await listPublishedPapers(db, alice);
    // The writing task was left blank: it scores 0 out of its default 15, so it is part of the maximum.
    expect(list[0]).toMatchObject({ inProgressAttemptId: null, attempts: 1, best: { score: 1, max: 20 } });
    expect((await listPublishedPapers(db, bob))[0].attempts).toBe(0);

    await setPaperStatus(db, paperId, "draft");
    expect(await listPublishedPapers(db, alice)).toEqual([]);
  });

  it("students may only read crops and audio of published tests", async () => {
    expect(await studentCanReadAsset(db, "tests/sample/crops/p1-abc.png")).toBe(true);
    expect(await studentCanReadAsset(db, "tests/sample/pages/p1.png")).toBe(false);
    expect(await studentCanReadAsset(db, "tests/sample/crops/../pages/p1.png")).toBe(false);
    // The archived listening set (transcript, subtitles, audio; scripts/listening/archive.ts) gives the answers away.
    for (const key of ["archive/listening/sample/2026-12-08-0123abcd/subtitles/part-1.vtt", "archive/listening/sample/2026-12-08-0123abcd/audio/part-1.mp3", "archive/listening/sample/2026-12-08-0123abcd/transcript.txt"]) {
      expect(await studentCanReadAsset(db, key)).toBe(false);
    }
    await setPaperStatus(db, paperId, "draft");
    expect(await studentCanReadAsset(db, "tests/sample/crops/p1-abc.png")).toBe(false);
  });
});

describe("shared paper cache", () => {
  it("serves every student the same cached, answer-free view", async () => {
    const [a, b] = await Promise.all([getPaperContent(db, paperId), getPaperContent(db, paperId)]);
    expect(a).toBe(b); // one load, one shared object
    expect(await getPaperContent(db, paperId)).toBe(a);
    expect(JSON.stringify(a)).not.toMatch(/"answer"|"correct"|accepted|explanation|Because bananas/);
    expect(Object.isFrozen(a.paper.parts[0].items[0].prompt)).toBe(true);
  });

  it("narrowing the whole-paper view equals building the view for those items directly", async () => {
    const t = (await loadTest(db, (await getPaperContent(db, paperId)).testId))!;
    const ids = [itemIds[1], itemIds[3]];
    const whole = toStudentPaper("Sample Test", t.papers[0], itemIds);
    expect(restrictStudentPaper(whole, ids)).toEqual(toStudentPaper("Sample Test", t.papers[0], ids));
    expect(whole.parts).toHaveLength(3); // the shared view itself is untouched
  });

  it("an edit invalidates it immediately", async () => {
    const before = await getPaperContent(db, paperId);
    await updateItem(db, itemIds[0], { prompt: { type: "mcq", stem: "Edited?", image: null, imageText: null, options: [{ key: "A", text: "x" }, { key: "B", text: "y" }] } });
    const after = await getPaperContent(db, paperId);
    expect(after).not.toBe(before);
    expect(JSON.stringify(after)).toContain("Edited?");
    expect(JSON.stringify(before)).not.toContain("Edited?");
  });

  it("unpublishing takes effect at once, and drafts are never cached", async () => {
    await getPaperContent(db, paperId);
    await setPaperStatus(db, paperId, "draft");
    const d1 = await getPaperContent(db, paperId);
    const d2 = await getPaperContent(db, paperId);
    expect(d1.status).toBe("draft");
    expect(d2).not.toBe(d1); // re-read every time while unpublished
    await expect(getPaperOverview(db, alice, paperId)).rejects.toThrow("试卷未发布");
    await expect(startAttempt(db, alice, { paperId, mode: "exam" }, T0)).rejects.toThrow("试卷未发布");

    await setPaperStatus(db, paperId, "published"); // published again: visible at once
    expect((await getPaperOverview(db, alice, paperId)).parts).toHaveLength(3);
  });

  it("the published-test set used for asset access follows publish and unpublish", async () => {
    expect(await studentCanReadAsset(db, "tests/sample/audio/a.mp3")).toBe(true);
    expect(await studentCanReadAsset(db, "tests/other/audio/a.mp3")).toBe(false);
    await setPaperStatus(db, paperId, "draft");
    expect(await studentCanReadAsset(db, "tests/sample/audio/a.mp3")).toBe(false);
    await setPaperStatus(db, paperId, "published");
    expect(await studentCanReadAsset(db, "tests/sample/audio/a.mp3")).toBe(true);
  });

  it("grading and starting still read the live answer key, not the cache", async () => {
    await getPaperContent(db, paperId); // warm
    const id = await startAttempt(db, alice, { paperId, mode: "practice" }, T0);
    await saveResponse(db, alice, id, itemIds[0], { value: "A" }, at(1));
    // The key is corrected after the cache was warmed...
    await updateItem(db, itemIds[0], { answer: { kind: "choice", correct: "A" }, answerSource: "admin" });
    await submitAttempt(db, alice, id, at(2));
    const r = await getAttemptResult(db, alice, id);
    expect(r.items.find((i) => i.itemId === itemIds[0])).toMatchObject({ status: "correct", score: 1 });
  });

  it("checked answers graded before snapshots existed still show the current key", async () => {
    const id = await startAttempt(db, alice, { paperId, mode: "practice" }, T0);
    await db.insert(responses).values({ attemptId: id, itemId: itemIds[0], value: "A", checked: true, status: "incorrect" }); // no snapshot: maxScore null
    const state = await getAttemptState(db, alice, id, at(1));
    expect(state.responses[itemIds[0]].checked).toMatchObject({ status: "incorrect", correctAnswer: "B  banana" });
    // and a snapshotted row keeps what it was graded with
    await db.update(responses).set({ maxScore: 1, correctAnswer: "graded-then", explanation: null }).where(eq(responses.attemptId, id));
    expect((await getAttemptState(db, alice, id, at(2))).responses[itemIds[0]].checked).toMatchObject({ correctAnswer: "graded-then" });
  });
});
