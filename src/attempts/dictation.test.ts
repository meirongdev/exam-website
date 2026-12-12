import { describe, expect, it } from "vitest";
import { createMemoryDb } from "@/db";
import { insertTestDocument, loadTest, setPaperStatus } from "@/content/repository";
import { applyStudyAttach, planStudyAttach } from "@/content/study";
import { createStudent } from "./students";
import {
  AttemptError,
  getAttemptResult,
  getDictationWorkspace,
  getPaperOverview,
  listPublishedPapers,
  resetDictation,
  saveDictationValues,
  startAttempt,
  submitAttempt,
  submitDictation,
} from "./service";
import { TestDocument } from "@/schema/content";
import { StudyDocument } from "@/schema/study";

async function seedPublishedListening() {
  const db = await createMemoryDb();
  const doc = TestDocument.parse({
    slug: "listen-study-sample",
    title: "Sample Listening Study",
    source: { file: "sample.pdf", pageCount: 1 },
    papers: [
      {
        kind: "listening",
        durationMin: 30,
        parts: [
          {
            number: 1,
            instructions: "Choose A, B or C.",
            context: "You will hear a short conversation.",
            sourcePages: [1],
            stimulus: { kind: "none" },
            audioAsset: "tests/listen-study-sample/audio/listening-part1-aaaaaaaaaaaa.mp3",
            items: [
              {
                number: 1,
                prompt: {
                  type: "mcq",
                  stem: "Where are they going?",
                  options: [
                    { key: "A", text: "Library" },
                    { key: "B", text: "Cinema" },
                    { key: "C", text: "Park" },
                  ],
                },
                answer: { kind: "choice", correct: "A" },
                answerSource: "answer_key",
              },
            ],
          },
        ],
      },
    ],
  });
  const testId = await insertTestDocument(db, doc, [{ page: 1, path: "tests/listen-study-sample/pages/p1.png", width: 100, height: 100 }]);
  const loaded = (await loadTest(db, testId))!;
  const paper = loaded.papers[0];
  await setPaperStatus(db, paper.id, "published");

  const study = StudyDocument.parse({
    slug: "listen-study-sample",
    collection: "ket-listening-book",
    order: 1,
    label: "Part 1 · Test 1",
    parts: [
      {
        part: 1,
        scriptBlocks: [
          {
            label: "Question 1",
            question: 1,
            startSec: 2.0,
            endSec: 10.5,
            turns: [
              {
                speaker: "Girl",
                gender: "f",
                startSec: 2.0,
                endSec: 6.0,
                segments: [
                  { kind: "text", text: "Let's walk to the " },
                  { kind: "blank", id: 1, answer: "library" },
                  { kind: "text", text: " at " },
                  { kind: "blank", id: 2, answer: "4.30", accepted: ["four thirty"], format: "time" },
                  { kind: "text", text: "." },
                ],
              },
            ],
          },
        ],
        vocabulary: [
          { term: "library", translation: "图书馆" },
          { term: "walk to", translation: "步行去" },
        ],
      },
    ],
  });

  const plan = await planStudyAttach(db, study);
  expect(plan.problems).toEqual([]);
  await applyStudyAttach(db, study);

  const studentId = await createStudent(db, { username: "alice", displayName: "Alice", password: "password123" });
  return { db, testId, paperId: paper.id, partId: paper.parts[0].id, studentId };
}

describe("listening dictation & study materials", () => {
  it("exposes collection metadata and strips answers from dictation blocks", async () => {
    const { db, paperId, studentId } = await seedPublishedListening();
    const list = await listPublishedPapers(db, studentId);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      studyCollection: "ket-listening-book",
      studyOrder: 1,
      studyLabel: "Part 1 · Test 1",
      studyPartCount: 1,
      dictationDoneParts: 0,
    });

    const ws = await getDictationWorkspace(db, studentId, paperId);
    expect(ws.parts).toHaveLength(1);
    expect(JSON.stringify(ws.parts[0].dictationBlocks)).not.toContain("library");
    expect(ws.parts[0].reviewBlocks[0].turns[0].segments[1]).toMatchObject({ kind: "blank", answer: "library" });
    expect(ws.parts[0].vocabulary).toHaveLength(2);
  });

  it("blocks dictation & transcript access while an exam attempt is in progress, then unlocks after submit", async () => {
    const { db, paperId, partId, studentId } = await seedPublishedListening();
    const now = new Date();
    const attemptId = await startAttempt(db, studentId, { paperId, mode: "exam" }, now);

    const overview = await getPaperOverview(db, studentId, paperId);
    expect(overview.examInProgress).toBe(true);
    expect(overview.studyParts).toHaveLength(1);

    await expect(getDictationWorkspace(db, studentId, paperId)).rejects.toThrow(AttemptError);
    await expect(saveDictationValues(db, studentId, partId, { "1": "library" })).rejects.toMatchObject({ code: "exam_in_progress" });

    await submitAttempt(db, studentId, attemptId, now);
    const result = await getAttemptResult(db, studentId, attemptId);
    expect(result.studyParts).toHaveLength(1);
    expect(result.studyParts[0].vocabulary).toHaveLength(2);

    const ws = await getDictationWorkspace(db, studentId, paperId);
    expect(ws.parts).toHaveLength(1);
  });

  it("saves drafts, grades dictation server-side, updates catalogue progress, and resets wrong blanks only", async () => {
    const { db, paperId, partId, studentId } = await seedPublishedListening();

    await saveDictationValues(db, studentId, partId, { "1": "library", "2": "wrong", "999": "ignored" });
    const ws1 = await getDictationWorkspace(db, studentId, paperId);
    expect(ws1.parts[0].draftValues).toEqual({ "1": "library", "2": "wrong" });

    const sub = await submitDictation(db, studentId, partId, { "1": "Library", "2": "5:00" });
    expect(sub.result.score).toBe(1);
    expect(sub.result.maxScore).toBe(2);
    expect(sub.result.blanks[1].status).toBe("correct");
    expect(sub.result.blanks[2].status).toBe("incorrect");

    const list = await listPublishedPapers(db, studentId);
    expect(list[0].dictationDoneParts).toBe(1);

    const retryWrong = await resetDictation(db, studentId, partId, "wrong");
    expect(retryWrong.values).toEqual({ "1": "Library" });

    const sub2 = await submitDictation(db, studentId, partId, { "1": "Library", "2": "four thirty" });
    expect(sub2.result.score).toBe(2);
    expect(sub2.result.percent).toBe(100);

    const overview = await getPaperOverview(db, studentId, paperId);
    expect(overview.studyParts[0]).toMatchObject({ attempts: 2, best: { score: 2, maxScore: 2 } });

    const cleared = await resetDictation(db, studentId, partId, "all");
    expect(cleared.values).toEqual({});
  });
});
