import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createMemoryDb, type Db } from "@/db";
import { attempts, items as itemsTable, responses } from "@/db/schema";
import { insertTestDocument, loadTest, setPaperStatus } from "@/content/repository";
import { TestDocument } from "@/schema/content";
import { countAttemptsToMarkByPaper, getAttemptDetail } from "./admin-results";
import { gradeWriting, MAX_FEEDBACK_LENGTH } from "./grade-writing";
import { AttemptError, checkItems, countPendingWriting, getAttemptResult, getPaperOverview, saveResponse, startAttempt, startRetry, submitAttempt } from "./service";
import { createStudent } from "./students";

const T0 = new Date("2026-12-06T10:00:00Z");
const at = (min: number) => new Date(T0.getTime() + min * 60_000);

/** Synthetic paper: Part 1 has two choice items (key B), Part 2 has two writing tasks (points 0 and 8). */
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
          items: [1, 2].map((n) => ({
            number: n,
            prompt: { type: "mcq", stem: `Q${n}?`, options: [{ key: "A", text: "apple" }, { key: "B", text: "banana" }] },
            answer: { kind: "choice", correct: "B" },
            answerSource: "admin",
          })),
        },
        {
          number: 2,
          instructions: "Write.",
          sourcePages: [1],
          items: [
            { number: 3, points: 0, prompt: { type: "writing", task: "Write an email.", minWords: 25 } },
            { number: 4, points: 8, prompt: { type: "writing", task: "Tell a story.", minWords: 35 } },
          ],
        },
      ],
    },
  ],
});

let db: Db;
let paperId: number;
let q1: number;
let q2: number;
let w1: number; // points 0: marked out of the default 15
let w2: number; // points 8
let alice: number;
let bob: number;

/** Alice gets Q1 right and Q2 wrong, and writes for the given writing items. */
async function submitted(student: number, writes: { w1?: string; w2?: string } = { w1: "Dear Sam, come to my party.", w2: "One day a cat..." }): Promise<number> {
  const id = await startAttempt(db, student, { paperId, mode: "exam" }, T0);
  await saveResponse(db, student, id, q1, { value: "B" }, at(1));
  await saveResponse(db, student, id, q2, { value: "A" }, at(1));
  if (writes.w1) await saveResponse(db, student, id, w1, { value: writes.w1 }, at(1));
  if (writes.w2) await saveResponse(db, student, id, w2, { value: writes.w2 }, at(1));
  await submitAttempt(db, student, id, at(10));
  return id;
}

async function stored(attemptId: number) {
  const [a] = await db.select().from(attempts).where(eq(attempts.id, attemptId));
  return { score: a.score, maxScore: a.maxScore };
}

beforeEach(async () => {
  db = await createMemoryDb();
  const testId = await insertTestDocument(db, doc, []);
  const t = (await loadTest(db, testId))!;
  paperId = t.papers[0].id;
  [q1, q2, w1, w2] = t.papers[0].parts.flatMap((p) => p.items.map((i) => i.id));
  await setPaperStatus(db, paperId, "published");
  alice = await createStudent(db, { username: "alice", displayName: "Alice", password: "secret1" });
  bob = await createStudent(db, { username: "bob", displayName: "Bob", password: "secret2" });
});

describe("before any marking", () => {
  it("the score covers the objective items only and says writing is pending", async () => {
    const id = await submitted(alice);
    const r = await getAttemptResult(db, alice, id);
    expect(r).toMatchObject({ score: 1, max: 2, percent: 50, writing: { total: 2, pending: 2, score: 0, max: 0 } });
    expect(r.items.filter((i) => i.type === "writing")).toMatchObject([
      { graded: false, feedback: null, markMax: 15 },
      { graded: false, feedback: null, markMax: 8 },
    ]);
    expect(await stored(id)).toEqual({ score: 1, maxScore: 2 });
    expect(await countPendingWriting(db, [id])).toEqual(new Map([[id, 2]]));
  });

  it("a blank writing answer is scored 0 on submit and never waits for marking", async () => {
    const id = await submitted(alice, { w2: "One day a cat..." }); // w1 left blank
    const r = await getAttemptResult(db, alice, id);
    expect(r.writing).toEqual({ total: 2, pending: 1, score: 0, max: 15 });
    expect(r.items.find((i) => i.itemId === w1)).toMatchObject({ graded: true, score: 0, max: 15, value: null });
    expect(await countPendingWriting(db, [id])).toEqual(new Map([[id, 1]]));
    await expect(gradeWriting(db, id, w1, { score: 3, feedback: null }, at(20))).rejects.toThrow("学生没有写这道题");
  });

  it("with nothing written at all the total includes the writing at 0", async () => {
    const id = await submitted(alice, {});
    expect(await getAttemptResult(db, alice, id)).toMatchObject({ score: 1, max: 25, writing: { pending: 0, score: 0, max: 23 } });
    expect(await stored(id)).toEqual({ score: 1, maxScore: 25 });
    expect(await countPendingWriting(db, [id])).toEqual(new Map());
  });

  it("practice checking a writing item does not mark it", async () => {
    const id = await startAttempt(db, alice, { paperId, mode: "practice" }, T0);
    await saveResponse(db, alice, id, w1, { value: "Dear Sam" }, at(1));
    await checkItems(db, alice, id, [w1], at(2));
    await submitAttempt(db, alice, id, at(3));
    expect((await getAttemptResult(db, alice, id)).items.find((i) => i.itemId === w1)).toMatchObject({ graded: false });
  });
});

describe("gradeWriting", () => {
  it("keeps writing out of the total until every writing item is marked, then includes it", async () => {
    const id = await submitted(alice);
    const first = await gradeWriting(db, id, w1, { score: 4, feedback: "Good, but check your spelling." }, at(20));
    expect(first).toEqual({ score: 4, max: 15, pending: 1, total: { score: 1, max: 2 } });
    expect(await getAttemptResult(db, alice, id)).toMatchObject({ score: 1, max: 2, writing: { pending: 1, score: 4, max: 15 } });
    expect(await stored(id)).toEqual({ score: 1, maxScore: 2 });

    const second = await gradeWriting(db, id, w2, { score: 6, feedback: null }, at(21));
    expect(second).toEqual({ score: 6, max: 8, pending: 0, total: { score: 11, max: 25 } });
    const r = await getAttemptResult(db, alice, id);
    expect(r).toMatchObject({ score: 11, max: 25, percent: 44, writing: { total: 2, pending: 0, score: 10, max: 23 } });
    // The stored total (read by the lists) is the result page's total.
    expect(await stored(id)).toEqual({ score: r.score, maxScore: r.max });
    expect(r.parts).toEqual([
      { number: 1, score: 1, max: 2 },
      { number: 2, score: 10, max: 23 },
    ]);
    expect(await countPendingWriting(db, [id])).toEqual(new Map());
  });

  it("before the last item is marked the parts leave writing out too", async () => {
    const id = await submitted(alice);
    await gradeWriting(db, id, w1, { score: 5, feedback: null }, at(20));
    expect((await getAttemptResult(db, alice, id)).parts).toEqual([
      { number: 1, score: 1, max: 2 },
      { number: 2, score: 0, max: 0 },
    ]);
  });

  it("the student sees the mark and the comment; another student cannot read the attempt", async () => {
    const id = await submitted(alice);
    await gradeWriting(db, id, w1, { score: 3, feedback: "  Nice email.\nAdd a greeting.  " }, at(20));
    const r = await getAttemptResult(db, alice, id);
    expect(r.items.find((i) => i.itemId === w1)).toMatchObject({ graded: true, score: 3, max: 15, feedback: "Nice email.\nAdd a greeting." });
    await expect(getAttemptResult(db, bob, id)).rejects.toBeInstanceOf(AttemptError);
  });

  it("marking again overwrites, and the maximum stays what it was when first marked", async () => {
    const id = await submitted(alice);
    await gradeWriting(db, id, w1, { score: 2, feedback: "First." }, at(20));
    await db.update(itemsTable).set({ points: 9 }).where(eq(itemsTable.id, w1)); // the item is edited later
    const again = await gradeWriting(db, id, w1, { score: 5, feedback: null }, at(30));
    expect(again).toMatchObject({ score: 5, max: 15 });
    await expect(gradeWriting(db, id, w1, { score: 16, feedback: null }, at(31))).rejects.toThrow("0 到 15");
    const row = (await db.select().from(responses).where(eq(responses.itemId, w1)))[0];
    expect(row).toMatchObject({ score: 5, maxScore: 15, feedback: null, status: "manual" });
    expect(row.gradedAt).toEqual(at(30));
  });

  it("refuses anything that is not a valid mark", async () => {
    const id = await submitted(alice);
    const mark = (score: number, feedback: string | null = null) => gradeWriting(db, id, w1, { score, feedback }, at(20));
    await expect(mark(-1)).rejects.toThrow("0 到 15");
    await expect(mark(16)).rejects.toThrow("0 到 15");
    await expect(mark(2.5)).rejects.toThrow("0 到 15");
    await expect(mark(Number.NaN)).rejects.toThrow("0 到 15");
    await expect(mark(3, "x".repeat(MAX_FEEDBACK_LENGTH + 1))).rejects.toThrow("评语最多");
    await mark(3, "x".repeat(MAX_FEEDBACK_LENGTH)); // the limit itself is fine
    // The second writing item is out of 8, not 15.
    await expect(gradeWriting(db, id, w2, { score: 9, feedback: null }, at(20))).rejects.toThrow("0 到 8");
    expect((await gradeWriting(db, id, w2, { score: 8, feedback: null }, at(20))).max).toBe(8);
  });

  it("refuses attempts, items and attempts of the wrong kind", async () => {
    const id = await submitted(alice);
    await expect(gradeWriting(db, 9999, w1, { score: 1, feedback: null }, at(20))).rejects.toThrow("作答记录不存在");
    await expect(gradeWriting(db, id, q1, { score: 1, feedback: null }, at(20))).rejects.toThrow("只有写作题");
    await expect(gradeWriting(db, id, 9999, { score: 1, feedback: null }, at(20))).rejects.toThrow("不在这次作答范围");

    const open = await startAttempt(db, bob, { paperId, mode: "exam" }, at(100));
    await saveResponse(db, bob, open, w1, { value: "Dear Sam" }, at(101));
    await expect(gradeWriting(db, open, w1, { score: 1, feedback: null }, at(102))).rejects.toThrow("还没有交卷");

    // A practice attempt on Part 1 only has no writing item at all.
    const part1 = await startAttempt(db, bob, { paperId, mode: "practice", partNumbers: [1] }, at(110));
    await submitAttempt(db, bob, part1, at(111));
    await expect(gradeWriting(db, part1, w1, { score: 1, feedback: null }, at(112))).rejects.toThrow("不在这次作答范围");
  });

  it("marking one attempt leaves the student's other attempts alone", async () => {
    const first = await submitted(alice);
    const retry = await startRetry(db, alice, first, "all", at(30));
    await saveResponse(db, alice, retry, w1, { value: "Dear Sam, again." }, at(31));
    await submitAttempt(db, alice, retry, at(40));
    await gradeWriting(db, first, w1, { score: 4, feedback: null }, at(50));
    expect((await getAttemptResult(db, alice, retry)).items.find((i) => i.itemId === w1)).toMatchObject({ graded: false });
    // `first` still has w2 to mark; `retry` wrote only w1 (w2 was left blank and scored 0 on submit).
    expect(await countPendingWriting(db, [first, retry])).toEqual(new Map([[first, 1], [retry, 1]]));
  });
});

describe("what the lists and the retry see", () => {
  it("'retry the wrong ones' never includes a writing item, marked or not", async () => {
    const id = await submitted(alice);
    await gradeWriting(db, id, w1, { score: 0, feedback: null }, at(20));
    const retry = await startRetry(db, alice, id, "wrong", at(30));
    const [a] = await db.select().from(attempts).where(eq(attempts.id, retry));
    expect(a.itemIds).toEqual([q2]);
  });

  it("the student's history flags attempts that still wait for the mark, and the score follows once marked", async () => {
    const id = await submitted(alice);
    expect((await getPaperOverview(db, alice, paperId)).history[0]).toMatchObject({ id, score: 1, maxScore: 2, writingPending: 2 });
    await gradeWriting(db, id, w1, { score: 4, feedback: null }, at(20));
    await gradeWriting(db, id, w2, { score: 8, feedback: null }, at(21));
    expect((await getPaperOverview(db, alice, paperId)).history[0]).toMatchObject({ id, score: 13, maxScore: 25, writingPending: 0 });
  });

  it("an unsubmitted attempt is never counted as waiting", async () => {
    const open = await startAttempt(db, alice, { paperId, mode: "practice" }, T0);
    await saveResponse(db, alice, open, w1, { value: "Dear Sam" }, at(1));
    await checkItems(db, alice, open, [w1], at(2)); // leaves a 'manual' response behind
    expect(await countPendingWriting(db, [open])).toEqual(new Map());
    expect((await countAttemptsToMarkByPaper(db)).get(paperId)).toBeUndefined();
  });

  it("the admin sees what waits, per paper and per attempt, and it goes away once marked", async () => {
    const a = await submitted(alice);
    const b = await submitted(bob);
    expect((await countAttemptsToMarkByPaper(db)).get(paperId)).toBe(2);
    expect((await getAttemptDetail(db, a, at(30))).siblings[0]).toMatchObject({ id: a, writingPending: 2 });

    await gradeWriting(db, a, w1, { score: 3, feedback: null }, at(40));
    await gradeWriting(db, a, w2, { score: 3, feedback: null }, at(41));
    expect((await countAttemptsToMarkByPaper(db)).get(paperId)).toBe(1);
    const detail = await getAttemptDetail(db, a, at(50));
    expect(detail.attempt.writingPending).toBe(0);
    expect(detail.result).toMatchObject({ score: 7, max: 25 });
    expect((await getAttemptDetail(db, b, at(50))).attempt.writingPending).toBe(2);
  });
});
