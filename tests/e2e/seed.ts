/**
 * Seeds an isolated database with a synthetic test (no copyrighted content), for
 * end-to-end tests and `pnpm demo`. Run with PGLITE_DIR / ASSETS_DIR pointing at
 * a throwaway location — see playwright.config.ts and scripts/demo.ts.
 */
import fs from "node:fs";
import sharp from "sharp";
import { getDb } from "@/db";
import { KET_LAYOUT } from "@/content/checks";
import { documentCrops, renderCrop } from "@/content/crops";
import { applyAttach, planAttach, type AudioInput } from "@/content/attach-audio";
import { insertTestDocument, loadTest, setPaperStatus, type PageAsset } from "@/content/repository";
import { applyStudyAttach } from "@/content/study";
import { saveResponse, startAttempt, submitAttempt } from "@/attempts/service";
import { createStudent } from "@/attempts/students";
import { writingAiDrafts } from "@/db/schema";
import { TestDocument, type TestDocumentInput } from "@/schema/content";
import { StudyDocument } from "@/schema/study";
import { assetsDir, writeAsset } from "@/storage/assets";

// The seed wipes these directories, so it only runs against throwaway locations
// (e2e tests, `pnpm demo`) and never against a real Postgres.
if (process.env.DATABASE_URL) throw new Error("refusing to seed: DATABASE_URL is set");
for (const dir of [process.env.PGLITE_DIR, process.env.ASSETS_DIR]) {
  if (!dir || !dir.split(/[\\/]/).some((seg) => seg === "e2e" || seg === "demo")) throw new Error("refusing to seed: PGLITE_DIR/ASSETS_DIR must be e2e or demo paths");
  fs.rmSync(dir, { recursive: true, force: true });
}

const input: TestDocumentInput = {
  slug: "e2e-sample",
  title: "E2E Sample Test",
  source: { file: "sample.pdf", pageCount: 2 },
  papers: [
    {
      kind: "reading_writing",
      durationMin: 60,
      parts: KET_LAYOUT.reading_writing.map((spec) => ({
        number: spec.part,
        instructions: spec.part >= 6 ? "Write." : "Choose the correct answer.",
        sourcePages: [spec.part === 1 ? 1 : 2],
        items: Array.from({ length: spec.to - spec.from + 1 }, (_, i) => {
          const number = spec.from + i;
          if (spec.part >= 6) {
            return { number, points: 0, prompt: { type: "writing" as const, task: `Writing task ${number}`, minWords: 25 } };
          }
          return {
            number,
            sourcePage: spec.part === 1 ? 1 : 2,
            prompt: {
              type: "mcq" as const,
              stem: `Sample question ${number}?`,
              image: number === 1 ? { page: 1, x: 0.1, y: 0.1, w: 0.3, h: 0.2 } : null,
              options: [
                { key: "A", text: `alpha ${number}` },
                { key: "B", text: `beta ${number}` },
                { key: "C", text: `gamma ${number}` },
              ],
            },
            answer: { kind: "choice" as const, correct: "A" },
            answerSource: "ai_suggested" as const,
          };
        }),
      })),
    },
  ],
};

const doc = TestDocument.parse(input);
const pages: PageAsset[] = [];
for (const page of [1, 2]) {
  const png = await sharp({ create: { width: 600, height: 800, channels: 3, background: page === 1 ? "#eef" : "#efe" } })
    .png()
    .toBuffer();
  pages.push({ page, path: await writeAsset(`tests/${doc.slug}/pages/p${page}.png`, png), width: 600, height: 800 });
}
for (const c of documentCrops(doc)) await renderCrop(doc.slug, pages, c);
const db = await getDb();
const id = await insertTestDocument(db, doc, pages);
console.log(`seeded test ${id} into ${process.env.PGLITE_DIR} (assets: ${assetsDir()})`);

// A published test for the student flow: confirmed answers, mixed item types.
const studentDoc = TestDocument.parse({
  slug: "e2e-student",
  title: "E2E Student Test",
  source: { file: "student.pdf", pageCount: 1 },
  papers: [
    {
      kind: "reading_writing",
      durationMin: 30,
      parts: [
        {
          number: 1,
          instructions: "For each question, choose the correct answer.",
          sourcePages: [1],
          // A reading text, so the student player shows its split view (text left, questions right).
          stimulus: {
            kind: "text",
            title: "Fruit at the market",
            body: "Every Saturday Mia goes to the market with her grandfather.\n\nThey always buy bananas, because they are yellow and sweet. Her grandfather likes apples, but Mia thinks they are too hard.\n\nAfter shopping they sit by the river and eat cherries.",
          },
          items: [1, 2, 3].map((n) => ({
            number: n,
            prompt: {
              type: "mcq",
              stem: `Which fruit is yellow? (${n})`,
              image: n === 1 ? { page: 1, x: 0.1, y: 0.1, w: 0.3, h: 0.2 } : null,
              imageText: n === 1 ? "A picture" : null,
              options: [{ key: "A", text: "apple" }, { key: "B", text: "banana" }, { key: "C", text: "cherry" }],
            },
            answer: { kind: "choice", correct: "B" },
            answerSource: "admin",
            explanation: n === 1 ? "Bananas are yellow." : null,
          })),
        },
        {
          number: 2,
          instructions: "Choose the correct word for each gap.",
          sourcePages: [1],
          stimulus: { kind: "text", title: "My Day", body: "I {{4}} up at seven and {{5}} breakfast." },
          items: [
            { number: 4, prompt: { type: "cloze_select", options: [{ key: "A", text: "get" }, { key: "B", text: "go" }, { key: "C", text: "make" }] }, answer: { kind: "choice", correct: "A" }, answerSource: "admin" },
            { number: 5, prompt: { type: "cloze_text" }, answer: { kind: "text", accepted: ["eat", "have"], format: "word" }, answerSource: "admin" },
          ],
        },
        {
          number: 3,
          instructions: "Write an email.",
          sourcePages: [1],
          items: [{ number: 6, points: 0, prompt: { type: "writing", task: "Write to your friend. Write **25 words** or more.", minWords: 25 } }],
        },
      ],
    },
  ],
});
const studentPages: PageAsset[] = [];
const png = await sharp({ create: { width: 600, height: 800, channels: 3, background: "#fee" } }).png().toBuffer();
studentPages.push({ page: 1, path: await writeAsset(`tests/${studentDoc.slug}/pages/p1.png`, png), width: 600, height: 800 });
for (const c of documentCrops(studentDoc)) await renderCrop(studentDoc.slug, studentPages, c);
const studentTestId = await insertTestDocument(db, studentDoc, studentPages);
const studentTest = (await loadTest(db, studentTestId))!;
await setPaperStatus(db, studentTest.papers[0].id, "published");
await createStudent(db, { username: "e2e-student", displayName: "小明", password: "student-pass" });
// Used only by the lockout test, so locking it cannot affect the other tests.
await createStudent(db, { username: "e2e-locked", displayName: "小锁", password: "locked-pass" });
console.log(`seeded published test ${studentTestId} and student e2e-student`);

// A listening test, still a draft, with audio linked the way `pnpm attach-audio` does it: the admin e2e
// listens to it and publishes it, the student e2e plays it. A silent mp3 is built by hand (no ffmpeg needed):
// 417-byte MPEG-1 Layer III frames, 26 ms each, which every browser decodes as silence.
function silentMp3(seconds: number, tag: string): Buffer {
  const frame = Buffer.alloc(417);
  frame.set([0xff, 0xfb, 0x90, 0x00]);
  return Buffer.concat([...Array.from({ length: Math.round(seconds / 0.026) }, () => frame), Buffer.from(tag)]);
}
const audioDoc = TestDocument.parse({
  slug: "e2e-audio",
  title: "E2E Audio Test",
  source: { file: "audio.pdf", pageCount: 1 },
  papers: [
    {
      kind: "listening",
      durationMin: 30,
      parts: KET_LAYOUT.listening.map((spec) => ({
        number: spec.part,
        instructions: "Listen and choose.",
        context: `You will hear a short talk for part ${spec.part}.`,
        sourcePages: [1],
        items: Array.from({ length: spec.to - spec.from + 1 }, (_, i) => ({
          number: spec.from + i,
          prompt: { type: "mcq" as const, stem: `Audio question ${spec.from + i}?`, options: [{ key: "A", text: "one" }, { key: "B", text: "two" }, { key: "C", text: "three" }] },
          answer: { kind: "choice" as const, correct: "A" },
          answerSource: "admin" as const,
        })),
      })),
    },
  ],
});
await insertTestDocument(db, audioDoc, []);
// Part 3 is long enough to switch Parts while it plays; Part 2 may be played twice, the others once.
const once: AudioInput[] = [
  { name: "part-1.mp3", bytes: silentMp3(1, "p1") },
  { name: "part-3.mp3", bytes: silentMp3(4, "p3") },
  { name: "part-4.mp3", bytes: silentMp3(1, "p4") },
  { name: "part-5.mp3", bytes: silentMp3(1, "p5") },
];
const twice: AudioInput[] = [{ name: "part-2.mp3", bytes: silentMp3(1, "p2") }];
await applyAttach(db, await planAttach(db, "e2e-audio", once, { plays: 1 }), once);
await applyAttach(db, await planAttach(db, "e2e-audio", twice, { plays: 2 }), twice);
await applyStudyAttach(
  db,
  StudyDocument.parse({
    slug: "e2e-audio",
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
            startSec: 0,
            endSec: 0.8,
            turns: [
              {
                speaker: "Girl",
                gender: "f",
                startSec: 0,
                endSec: 0.8,
                segments: [
                  { kind: "text", text: "Let's visit the " },
                  { kind: "blank", id: 1, answer: "museum" },
                  { kind: "text", text: " on " },
                  { kind: "blank", id: 2, answer: "Friday" },
                  { kind: "text", text: "." },
                ],
              },
            ],
          },
        ],
        vocabulary: [
          { term: "museum", translation: "博物馆" },
          { term: "visit", translation: "参观" },
        ],
      },
    ],
  }),
);
await createStudent(db, { username: "e2e-listener", displayName: "小听", password: "listen-pass" });
await createStudent(db, { username: "e2e-dictation", displayName: "小精", password: "dict-pass" });
console.log("seeded draft listening test e2e-audio (audio + study linked) and students e2e-listener, e2e-dictation");

// Students for the admin results view: one has handed in an exam (3 of 5 correct, writing not marked yet),
// the other has done nothing. A third one is only for the marking test, which changes its attempt.
const studentItems = studentTest.papers[0].parts.flatMap((part) => part.items);
const reporter = await createStudent(db, { username: "e2e-report", displayName: "小报", password: "report-pass" });
await createStudent(db, { username: "e2e-idle", displayName: "小闲", password: "idle-pass" });
const reportPaperId = studentTest.papers[0].id;
const started = new Date();
const reportAttempt = await startAttempt(db, reporter, { paperId: reportPaperId, mode: "exam" }, started);
const writingItem = studentItems[5]; // the writing task, out of the default 15
for (const [index, value] of [[0, "B"], [1, "A"], [3, "A"], [4, "eat"]] as const) {
  await saveResponse(db, reporter, reportAttempt, studentItems[index].id, { value }, started);
}
await saveResponse(db, reporter, reportAttempt, writingItem.id, { value: "Dear Sam, please come to my house on Saturday." }, started);
await submitAttempt(db, reporter, reportAttempt, new Date(started.getTime() + 60_000));
console.log("seeded e2e-report (submitted exam, 3/5, writing waiting to be marked) and e2e-idle");

// Only the marking test touches this one: 1 of 5 correct, and a writing answer to mark.
const marked = await createStudent(db, { username: "e2e-mark", displayName: "小批", password: "mark-pass" });
const markAttempt = await startAttempt(db, marked, { paperId: reportPaperId, mode: "exam" }, started);
await saveResponse(db, marked, markAttempt, studentItems[0].id, { value: "B" }, started);
await saveResponse(db, marked, markAttempt, writingItem.id, { value: "Hi Tom, I like your new bike. Can I ride it?" }, started);
await submitAttempt(db, marked, markAttempt, new Date(started.getTime() + 60_000));
console.log("seeded e2e-mark (submitted exam, 1/5, writing waiting to be marked)");

// Only the AI-draft test touches this one: a writing answer waiting to be marked, and a finished AI draft for it
// (AI marking itself is off in the e2e run: no LLM is configured, so the draft is put in by hand).
const drafted = await createStudent(db, { username: "e2e-draft", displayName: "小稿", password: "draft-pass" });
const draftAttempt = await startAttempt(db, drafted, { paperId: reportPaperId, mode: "exam" }, started);
await saveResponse(db, drafted, draftAttempt, writingItem.id, { value: "Hi Ann, I goes to the park on Sunday. Come with me!" }, started);
await submitAttempt(db, drafted, draftAttempt, new Date(started.getTime() + 60_000));
const seededDraft = {
  attemptId: draftAttempt,
  itemId: writingItem.id,
  status: "done" as const,
  score: 11,
  maxScore: 15,
  feedback: "整体写得不错，邀请很清楚。注意第一句的动词要用 go。",
  details: { coveredPoints: ["where", "when"], errors: [{ text: "I goes", fix: "I go" }], criteria: { content: 4, organisation: 3, language: 4 } },
  model: "seed-model",
  promptVersion: "seed",
  finishedAt: new Date(),
};
// If an LLM is configured in the shell, the submit above already queued a draft: replace it.
await db.insert(writingAiDrafts).values(seededDraft).onConflictDoUpdate({ target: [writingAiDrafts.attemptId, writingAiDrafts.itemId], set: seededDraft });
console.log("seeded e2e-draft (submitted exam, writing waiting to be marked, with an AI draft)");
process.exit(0);
