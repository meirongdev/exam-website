import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createMemoryDb, type Db } from "@/db";
import { attempts, responses } from "@/db/schema";
import { insertTestDocument, loadTest, setPaperStatus, updateItem } from "@/content/repository";
import { TestDocument } from "@/schema/content";
import { attemptStatus, countSubmittedStudentsByPaper, getAttemptDetail, listPaperResults } from "./admin-results";
import { AttemptError, DEADLINE_GRACE_MS, getAttemptResult, saveResponse, startAttempt, startRetry, submitAttempt } from "./service";
import { createStudent, setStudentDisabled } from "./students";

const T0 = new Date("2026-12-06T10:00:00Z");
const at = (min: number) => new Date(T0.getTime() + min * 60_000);

/** Synthetic paper: Part 1 has 3 choice items (key B), Part 2 has 2 one-word gaps, Part 3 is a writing task. */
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
let carol: number;

/**
 * Answers `n` of the three Part 1 items correctly, writes something for the writing task (so it
 * waits for the admin's mark and the score covers the objective items only), then submits.
 * Returns the attempt id.
 */
async function finishedExam(student: number, correct: number, start: Date, end: Date): Promise<number> {
  const id = await startAttempt(db, student, { paperId, mode: "exam" }, start);
  for (let i = 0; i < correct; i++) await saveResponse(db, student, id, itemIds[i], { value: "B" }, start);
  await saveResponse(db, student, id, itemIds[5], { value: "Dear Sam, thank you for the invitation." }, start);
  await submitAttempt(db, student, id, end);
  return id;
}

beforeEach(async () => {
  db = await createMemoryDb();
  const testId = await insertTestDocument(db, doc, []);
  const t = (await loadTest(db, testId))!;
  paperId = t.papers[0].id;
  itemIds = t.papers[0].parts.flatMap((p) => p.items.map((i) => i.id));
  await setPaperStatus(db, paperId, "published");
  alice = await createStudent(db, { username: "alice", displayName: "Alice", password: "secret1" });
  bob = await createStudent(db, { username: "bob", displayName: "Bob", password: "secret2" });
  carol = await createStudent(db, { username: "carol", displayName: "Carol", password: "secret3" });
});

describe("attemptStatus", () => {
  const exam = { mode: "exam" as const, deadlineAt: at(60), submittedAt: null };

  it("is submitted as soon as there is a submission time", () => {
    expect(attemptStatus({ ...exam, submittedAt: at(30) }, at(500))).toBe("submitted");
  });

  it("an exam is only expired once the deadline and the grace window have passed", () => {
    expect(attemptStatus(exam, at(59))).toBe("open");
    expect(attemptStatus(exam, new Date(at(60).getTime() + DEADLINE_GRACE_MS))).toBe("open");
    expect(attemptStatus(exam, new Date(at(60).getTime() + DEADLINE_GRACE_MS + 1))).toBe("expired");
  });

  it("practice has no deadline, so it never expires", () => {
    expect(attemptStatus({ mode: "practice", deadlineAt: null, submittedAt: null }, at(100000))).toBe("open");
  });
});

describe("listPaperResults", () => {
  it("lists every student, including those who have not done the paper", async () => {
    await finishedExam(alice, 3, T0, at(20));
    const r = await listPaperResults(db, paperId, at(30));
    expect(r.rows.map((x) => x.student.username)).toEqual(["alice", "bob", "carol"]);
    expect(r.rows[0]).toMatchObject({ attemptCount: 1, counted: { score: 3, maxScore: 5, percent: 60, mode: "exam", status: "submitted" }, bestPercent: 60 });
    expect(r.rows[1]).toMatchObject({ attemptCount: 0, counted: null, bestPercent: null, latest: null });
    expect(r.summary).toMatchObject({ activeStudents: 3, submittedStudents: 1, averagePercent: 60, maxPercent: 60, minPercent: 60 });
  });

  it("counts the latest submitted whole-paper attempt and reports the best separately", async () => {
    await finishedExam(alice, 3, T0, at(20)); // 60%
    await finishedExam(alice, 1, at(100), at(110)); // 20%, later
    const [row] = (await listPaperResults(db, paperId, at(200))).rows;
    expect(row.attemptCount).toBe(2);
    expect(row.counted).toMatchObject({ percent: 20 });
    expect(row.bestPercent).toBe(60);
  });

  it("retrying only the wrong items does not replace the counted attempt, but retrying everything does", async () => {
    const first = await finishedExam(alice, 1, T0, at(20)); // 1 of 5 -> 20%
    const wrong = await startRetry(db, alice, first, "wrong", at(30));
    await saveResponse(db, alice, wrong, itemIds[1], { value: "B" }, at(31));
    await submitAttempt(db, alice, wrong, at(40));
    let [row] = (await listPaperResults(db, paperId, at(50))).rows;
    expect(row.attemptCount).toBe(2);
    expect(row.counted).toMatchObject({ id: first, percent: 20, wholePaper: true });
    expect(row.latest).toMatchObject({ id: wrong, wholePaper: false });

    const again = await startRetry(db, alice, first, "all", at(60));
    for (const i of [0, 1, 2]) await saveResponse(db, alice, again, itemIds[i], { value: "B" }, at(61));
    await saveResponse(db, alice, again, itemIds[5], { value: "Dear Sam, thank you." }, at(61));
    await submitAttempt(db, alice, again, at(70));
    [row] = (await listPaperResults(db, paperId, at(80))).rows;
    expect(row.counted).toMatchObject({ id: again, percent: 60, isRetry: true });
    expect(row.bestPercent).toBe(60);
  });

  it("a practice attempt on chosen parts is not a whole-paper result", async () => {
    const p = await startAttempt(db, alice, { paperId, mode: "practice", partNumbers: [1] }, T0);
    await saveResponse(db, alice, p, itemIds[0], { value: "B" }, at(1));
    await submitAttempt(db, alice, p, at(5));
    const [row] = (await listPaperResults(db, paperId, at(10))).rows;
    expect(row.counted).toBeNull();
    expect(row.bestPercent).toBeNull();
    expect(row.latest).toMatchObject({ id: p, status: "submitted", wholePaper: false });
  });

  it("statistics ignore unfinished attempts and average over students, not attempts", async () => {
    await finishedExam(alice, 3, T0, at(20)); // 60%
    await finishedExam(alice, 3, at(100), at(110)); // alice again, still 60%
    await finishedExam(bob, 1, T0, at(20)); // 20%
    await startAttempt(db, carol, { paperId, mode: "exam" }, at(120)); // in progress
    const r = await listPaperResults(db, paperId, at(130));
    expect(r.summary).toEqual({
      activeStudents: 3,
      submittedStudents: 2,
      averagePercent: 40,
      maxPercent: 60,
      minPercent: 20,
      attemptsToMark: 3, // alice twice, bob once: all wrote something that is not marked yet
      countedToMark: 2, // alice's latest and bob's
    });
    expect(r.rows[2]).toMatchObject({ counted: null, latest: { status: "open" } });
  });

  it("shows an unsubmitted exam past its deadline as expired and does not grade it", async () => {
    const e = await startAttempt(db, alice, { paperId, mode: "exam" }, T0);
    await saveResponse(db, alice, e, itemIds[0], { value: "B" }, at(5));
    const before = await db.select().from(attempts).where(eq(attempts.id, e));
    const [row] = (await listPaperResults(db, paperId, at(90))).rows;
    expect(row).toMatchObject({ counted: null, latest: { id: e, status: "expired" } });
    expect((await listPaperResults(db, paperId, at(90))).summary.submittedStudents).toBe(0);
    expect(await db.select().from(attempts).where(eq(attempts.id, e))).toEqual(before); // reading wrote nothing
  });

  it("disabled students are listed only when they have attempts, and never enter the statistics", async () => {
    await finishedExam(bob, 3, T0, at(20));
    await setStudentDisabled(db, bob, true);
    await setStudentDisabled(db, carol, true);
    const r = await listPaperResults(db, paperId, at(30));
    expect(r.rows.map((x) => [x.student.username, x.student.disabled])).toEqual([["alice", false], ["bob", true]]);
    expect(r.summary).toEqual({ activeStudents: 1, submittedStudents: 0, averagePercent: null, maxPercent: null, minPercent: null, attemptsToMark: 0, countedToMark: 0 });
    expect(r.rows[1].counted).toMatchObject({ percent: 60 }); // still visible on its own row
  });

  it("still works for a paper that has been unpublished since", async () => {
    await finishedExam(alice, 3, T0, at(20));
    await setPaperStatus(db, paperId, "draft");
    const r = await listPaperResults(db, paperId, at(30));
    expect(r.paper.status).toBe("draft");
    expect(r.rows[0].counted).toMatchObject({ percent: 60 });
  });

  it("rejects a paper that does not exist", async () => {
    await expect(listPaperResults(db, 9999, T0)).rejects.toBeInstanceOf(AttemptError);
  });
});

describe("getAttemptDetail", () => {
  it("lets the admin read any student's graded attempt, while a student still cannot read another's", async () => {
    const id = await finishedExam(alice, 2, T0, at(20));
    const d = await getAttemptDetail(db, id, at(30));
    expect(d.student).toMatchObject({ username: "alice", displayName: "Alice" });
    expect(d.paper).toMatchObject({ testTitle: "Sample Test", kind: "reading_writing" });
    expect(d.result).toMatchObject({ score: 2, max: 5, percent: 40 });
    expect(d.result?.items[0]).toMatchObject({ yourAnswer: "B  banana", status: "correct" });
    expect(d.result?.items[2]).toMatchObject({ status: "unanswered", correctAnswer: "B  banana" });
    expect(d.result?.items[5]).toMatchObject({ type: "writing", status: "manual", graded: false, value: "Dear Sam, thank you for the invitation." });
    expect(d.result?.writing).toEqual({ total: 1, pending: 1, score: 0, max: 0 });
    expect(d.attempt.writingPending).toBe(1);
    expect(d.saved).toEqual([]);
    // The student-facing function keeps refusing other students' attempts.
    await expect(getAttemptResult(db, bob, id)).rejects.toBeInstanceOf(AttemptError);
    expect((await getAttemptResult(db, alice, id)).score).toBe(2);
  });

  it("shows the writing task text in full", async () => {
    const e = await startAttempt(db, alice, { paperId, mode: "exam" }, T0);
    await saveResponse(db, alice, e, itemIds[5], { value: "Dear Robbie,\nSee you soon." }, at(1));
    await submitAttempt(db, alice, e, at(10));
    const d = await getAttemptDetail(db, e, at(20));
    expect(d.result?.items.at(-1)).toMatchObject({ type: "writing", status: "manual", value: "Dear Robbie,\nSee you soon." });
  });

  it("keeps showing the key an attempt was graded against after the admin edits the item", async () => {
    const id = await finishedExam(alice, 1, T0, at(20));
    await setPaperStatus(db, paperId, "draft"); // the editor only allows edits on an unpublished paper
    await updateItem(db, itemIds[0], { answer: { kind: "choice", correct: "C" } });
    await setPaperStatus(db, paperId, "published");
    const d = await getAttemptDetail(db, id, at(30));
    expect(d.result?.items[0]).toMatchObject({ status: "correct", correctAnswer: "B  banana" });
  });

  it("an unsubmitted attempt shows the saved answers ungraded, and viewing it writes nothing", async () => {
    const e = await startAttempt(db, alice, { paperId, mode: "exam" }, T0);
    await saveResponse(db, alice, e, itemIds[0], { value: "C" }, at(5));
    const attemptBefore = await db.select().from(attempts).where(eq(attempts.id, e));
    const responsesBefore = await db.select().from(responses).where(eq(responses.attemptId, e));

    const d = await getAttemptDetail(db, e, at(90)); // far past the deadline
    expect(d.attempt.status).toBe("expired");
    expect(d.result).toBeNull();
    expect(d.saved).toHaveLength(6);
    expect(d.saved[0]).toMatchObject({ number: 1, value: "C", yourAnswer: "C  cherry" });
    expect(d.saved[1]).toMatchObject({ number: 2, value: null, yourAnswer: null });

    expect(await db.select().from(attempts).where(eq(attempts.id, e))).toEqual(attemptBefore);
    expect(await db.select().from(responses).where(eq(responses.attemptId, e))).toEqual(responsesBefore);
  });

  it("lists only this student's attempts on the paper, newest first", async () => {
    const a1 = await finishedExam(alice, 1, T0, at(20));
    const a2 = await finishedExam(alice, 2, at(100), at(110));
    await finishedExam(bob, 3, T0, at(20));
    const d = await getAttemptDetail(db, a1, at(200));
    expect(d.siblings.map((s) => s.id)).toEqual([a2, a1]);
  });

  it("rejects an attempt that does not exist", async () => {
    await expect(getAttemptDetail(db, 9999, T0)).rejects.toBeInstanceOf(AttemptError);
  });
});

describe("countSubmittedStudentsByPaper", () => {
  it("counts distinct students with a submitted attempt, not attempts or open ones", async () => {
    await finishedExam(alice, 1, T0, at(20));
    await finishedExam(alice, 2, at(100), at(110));
    await finishedExam(bob, 3, T0, at(20));
    await startAttempt(db, carol, { paperId, mode: "exam" }, at(200)); // open
    expect((await countSubmittedStudentsByPaper(db)).get(paperId)).toBe(2);
  });

  it("has no entry for a paper nobody has handed in", async () => {
    expect((await countSubmittedStudentsByPaper(db)).get(paperId)).toBeUndefined();
  });
});
