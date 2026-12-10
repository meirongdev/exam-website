import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import type { z } from "zod";
import { createMemoryDb, type Db } from "@/db";
import { attempts, responses, writingAiDrafts } from "@/db/schema";
import { insertTestDocument, loadTest, setPaperStatus } from "@/content/repository";
import { gradeWriting } from "@/attempts/grade-writing";
import { getAttemptResult, saveResponse, startAttempt, submitAttempt } from "@/attempts/service";
import { createStudent } from "@/attempts/students";
import { PROMPT_VERSION } from "@/grading/prompts/mark-writing";
import type { LlmCallOptions, LlmClient, LlmPart } from "@/llm/client";
import { TestDocument } from "@/schema/content";
import { aiMarkingConfig, aiMarkingEnabled, MAX_TRIES, RETRY_DELAY_MS, STALE_RUNNING_MS } from "./config";
import { claimNext, countAttemptsWithDraftReadyByPaper, draftsOfAttempt, enqueueDrafts, failDraft, recoverStale, requeueDraft } from "./queue";
import { requestDraft } from "./request";
import { createWorker, loadDraftInput, processOne } from "./worker";

const T0 = new Date("2026-12-08T10:00:00Z");
const at = (min: number) => new Date(T0.getTime() + min * 60_000);

/** Synthetic paper: Part 1 has two choice items, Part 2 three writing tasks (w1 with marking notes, w2 out of 8, w3 with a picture). */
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
            {
              number: 3,
              points: 0,
              prompt: { type: "writing", task: "Write an email.", minWords: 25 },
              answer: { kind: "rubric", notes: "Say when, where and what.", modelAnswer: "Hi Sam! My party is on Sunday." },
              answerSource: "admin",
            },
            { number: 4, points: 8, prompt: { type: "writing", task: "Tell a story.", minWords: 35 } },
            { number: 5, points: 0, prompt: { type: "writing", task: "Look at the pictures.", minWords: 35, images: [{ page: 1, x: 0, y: 0, w: 1, h: 1 }] } },
          ],
        },
      ],
    },
  ],
});

let db: Db;
let paperId: number;
let w1: number; // out of the default 15, has notes and a model answer
let w2: number; // out of 8
let w3: number; // out of the default 15, has a picture and no notes
let alice: number;

const goodReply = { coveredPoints: ["when", "where"], errors: [{ text: "I birthday", fix: "My birthday" }, { text: "Come with me!", fix: "Come with me!" }], content: 4, organisation: 3, language: 4, feedback: "写得不错，注意时态。" };

/** A model that answers with what `reply` returns (or throws), recording what it was sent. */
function fakeClient(reply: () => unknown = () => goodReply) {
  const calls: { system: string; text: string; options?: LlmCallOptions }[] = [];
  const client: LlmClient = {
    description: "fake @ test",
    model: "fake-model",
    async parse<T extends z.ZodType>(schema: T, system: string, content: LlmPart[], options?: LlmCallOptions): Promise<z.infer<T>> {
      calls.push({ system, text: content.map((p) => (p.type === "text" ? p.text : "[image]")).join("\n"), options });
      return schema.parse(reply());
    },
  };
  return { client, calls };
}

async function submitted(writes: { w1?: string; w2?: string; w3?: string }): Promise<number> {
  const id = await startAttempt(db, alice, { paperId, mode: "exam" }, T0);
  for (const [itemId, value] of [[w1, writes.w1], [w2, writes.w2], [w3, writes.w3]] as const) {
    if (value) await saveResponse(db, alice, id, itemId, { value }, at(1));
  }
  await submitAttempt(db, alice, id, at(10));
  return id;
}

const draftOf = async (attemptId: number, itemId: number) => (await draftsOfAttempt(db, attemptId)).get(itemId);

beforeEach(async () => {
  db = await createMemoryDb();
  const testId = await insertTestDocument(db, doc, []);
  const t = (await loadTest(db, testId))!;
  paperId = t.papers[0].id;
  [, , w1, w2, w3] = t.papers[0].parts.flatMap((p) => p.items.map((i) => i.id));
  await setPaperStatus(db, paperId, "published");
  alice = await createStudent(db, { username: "alice", displayName: "Alice", password: "secret1" });
});

afterEach(() => vi.unstubAllEnvs());

const enable = () => {
  vi.stubEnv("LLM_BASE_URL", "http://llm.test/v1");
  vi.stubEnv("LLM_MODEL", "test-model");
};

describe("configuration", () => {
  it("is off unless an endpoint and a model are set", () => {
    expect(aiMarkingEnabled({})).toBe(false);
    expect(aiMarkingEnabled({ LLM_BASE_URL: "http://x/v1" })).toBe(false);
    expect(aiMarkingConfig({ LLM_MODEL: "m" })).toBeNull();
    expect(aiMarkingEnabled({ LLM_BASE_URL: "http://x/v1", LLM_MODEL: "m" })).toBe(true);
  });

  it("has a short timeout and one worker by default, and takes overrides", () => {
    const env = { LLM_BASE_URL: "http://x/v1", LLM_MODEL: "m", LLM_TIMEOUT_MS: "600000" };
    expect(aiMarkingConfig(env)).toMatchObject({ llm: { model: "m", timeoutMs: 60_000 }, concurrency: 1 });
    expect(aiMarkingConfig({ ...env, AI_MARKING_TIMEOUT_MS: "5000", AI_MARKING_CONCURRENCY: "2" })).toMatchObject({ llm: { timeoutMs: 5000 }, concurrency: 2 });
    expect(() => aiMarkingConfig({ ...env, AI_MARKING_CONCURRENCY: "0" })).toThrow("AI_MARKING_CONCURRENCY");
  });
});

describe("queueing at submit", () => {
  it("queues nothing when AI marking is not configured", async () => {
    const id = await submitted({ w1: "Hi Sam" });
    expect(await draftsOfAttempt(db, id)).toEqual(new Map());
  });

  it("queues each writing answer that has text, and not a blank one", async () => {
    enable();
    const id = await submitted({ w1: "Hi Sam, come to my party.", w3: "A cat." }); // w2 left blank: scored 0, nothing to draft
    const drafts = await draftsOfAttempt(db, id);
    expect([...drafts.keys()].sort()).toEqual([w1, w3].sort());
    expect([...drafts.values()].map((d) => d.status)).toEqual(["pending", "pending"]);
  });

  it("never fails the submit when the queue cannot be written", async () => {
    enable();
    await db.execute(sql`drop table writing_ai_drafts`);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const id = await submitted({ w1: "Hi Sam" });
    expect((await db.select().from(attempts).where(eq(attempts.id, id)))[0].submittedAt).not.toBeNull();
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });
});

describe("the queue", () => {
  it("hands out the oldest due draft first, once, and not one that is not due yet", async () => {
    const id = await submitted({ w1: "a", w2: "b" });
    await enqueueDrafts(db, id, [w2], at(11));
    await enqueueDrafts(db, id, [w1], at(12));
    await enqueueDrafts(db, id, [w3], at(60)); // not due
    const first = await claimNext(db, at(20));
    expect(first).toMatchObject({ itemId: w2, status: "running", tries: 1 });
    expect(await claimNext(db, at(20))).toMatchObject({ itemId: w1 });
    expect(await claimNext(db, at(20))).toBeNull();
    expect(await claimNext(db, at(61))).toMatchObject({ itemId: w3 });
  });

  it("queuing again leaves a draft that is already there alone", async () => {
    const id = await submitted({ w1: "a" });
    await enqueueDrafts(db, id, [w1], at(11));
    const row = (await claimNext(db, at(12)))!;
    await enqueueDrafts(db, id, [w1], at(13));
    expect(await draftOf(id, w1)).toMatchObject({ status: "running", tries: row.tries });
  });

  it("a failed try waits and goes again, then gives up", async () => {
    const id = await submitted({ w1: "a" });
    await enqueueDrafts(db, id, [w1], at(11));
    const first = (await claimNext(db, at(12)))!;
    expect(await failDraft(db, first, "timeout", at(12))).toBe("pending");
    expect(await claimNext(db, at(12))).toBeNull(); // waiting out the delay
    const later = new Date(at(12).getTime() + RETRY_DELAY_MS);
    const second = (await claimNext(db, later))!;
    expect(second.tries).toBe(2);
    expect(MAX_TRIES).toBe(2);
    expect(await failDraft(db, second, "timeout", later)).toBe("failed");
    expect(await draftOf(id, w1)).toMatchObject({ status: "failed", error: "timeout" });
    expect(await claimNext(db, at(120))).toBeNull();
  });

  it("puts a draft that a dead process left running back, or fails it if it keeps doing that", async () => {
    const id = await submitted({ w1: "a", w2: "b" });
    await enqueueDrafts(db, id, [w1, w2], at(11));
    await claimNext(db, at(12)); // w1 running, tries 1
    await claimNext(db, at(12)); // w2 running, tries 1
    await db.update(writingAiDrafts).set({ tries: MAX_TRIES }).where(eq(writingAiDrafts.itemId, w2));
    const fresh = new Date(at(12).getTime() + STALE_RUNNING_MS - 1000);
    expect(await recoverStale(db, fresh)).toBe(0);
    const stale = new Date(at(12).getTime() + STALE_RUNNING_MS + 1000);
    expect(await recoverStale(db, stale)).toBe(2);
    expect(await draftOf(id, w1)).toMatchObject({ status: "pending" });
    expect(await draftOf(id, w2)).toMatchObject({ status: "failed" });
  });
});

describe("processOne", () => {
  it("does nothing when the queue is empty", async () => {
    const { client, calls } = fakeClient();
    expect(await processOne(db, client, () => at(20))).toBe(false);
    expect(calls).toHaveLength(0);
  });

  it("drafts a mark, scaled to what the item is out of, and records where it came from", async () => {
    const id = await submitted({ w1: "Hi Sam, party on Sunday at my house.", w2: "One day a cat..." });
    await enqueueDrafts(db, id, [w2], at(11));
    const { client, calls } = fakeClient();
    expect(await processOne(db, client, () => at(20))).toBe(true);
    expect(await draftOf(id, w2)).toMatchObject({
      status: "done",
      score: 6, // 4 + 3 + 4 = 11 of 15 → 11/15 × 8 = 5.9
      maxScore: 8,
      feedback: "写得不错，注意时态。",
      details: {
        coveredPoints: ["when", "where"],
        errors: [{ text: "I birthday", fix: "My birthday" }],
        criteria: { content: 4, organisation: 3, language: 4 },
      },
      model: "fake-model",
      promptVersion: PROMPT_VERSION,
      error: null,
    });
    expect(calls[0].options).toEqual({ reasoningEffort: "none", maxTokens: 800 });
    expect(calls[0].text).toContain("One day a cat...");
  });

  it("gives the model the teacher's notes and model answer", async () => {
    const id = await submitted({ w1: "Hi Sam" });
    await enqueueDrafts(db, id, [w1], at(11));
    const { client, calls } = fakeClient();
    await processOne(db, client, () => at(20));
    expect(calls[0].text).toContain("Say when, where and what.");
    expect(calls[0].text).toContain("Hi Sam! My party is on Sunday.");
    expect(await draftOf(id, w1)).toMatchObject({ score: 11, maxScore: 15 }); // content 4 + organisation 3 + language 4
  });

  it("gives a comment but no score when the task has pictures the model cannot see and no notes say what they show", async () => {
    const id = await submitted({ w3: "A cat sat on a mat." });
    await enqueueDrafts(db, id, [w3], at(11));
    const { client } = fakeClient();
    await processOne(db, client, () => at(20));
    expect(await draftOf(id, w3)).toMatchObject({
      status: "done",
      score: null,
      maxScore: 15,
      feedback: "写得不错，注意时态。",
      // Organisation and language can be judged from the text; content cannot.
      details: { criteria: { content: null, organisation: 3, language: 4 } },
    });
  });

  it("retries a bad reply, then gives up, without keeping the student's text in the reason", async () => {
    const answer = "My secret essay text that must not leak.";
    const id = await submitted({ w1: answer });
    await enqueueDrafts(db, id, [w1], at(11));
    const { client } = fakeClient(() => {
      throw new Error(`LLM request failed: HTTP 400 {"echo":"${answer}"}`);
    });
    await processOne(db, client, () => at(20));
    expect(await draftOf(id, w1)).toMatchObject({ status: "pending", tries: 1 });
    await processOne(db, client, () => new Date(at(20).getTime() + RETRY_DELAY_MS));
    const d = (await draftOf(id, w1))!;
    expect(d).toMatchObject({ status: "failed", tries: 2 });
    expect(d.error).toContain("HTTP 400");
    expect(d.error).not.toContain("secret essay");
  });

  it("treats a reply that is not a valid draft as a failed try", async () => {
    const id = await submitted({ w1: "Hi" });
    await enqueueDrafts(db, id, [w1], at(11));
    const { client } = fakeClient(() => ({ ...goodReply, content: 9 }));
    await processOne(db, client, () => at(20));
    expect(await draftOf(id, w1)).toMatchObject({ status: "pending", tries: 1, score: null });
  });

  it("drops the draft, without asking the model, when the teacher marked the answer first", async () => {
    const id = await submitted({ w1: "Hi Sam" });
    await enqueueDrafts(db, id, [w1], at(11));
    await gradeWriting(db, id, w1, { score: 3, feedback: null }, at(15));
    const { client, calls } = fakeClient();
    expect(await processOne(db, client, () => at(20))).toBe(true);
    expect(calls).toHaveLength(0);
    expect(await draftOf(id, w1)).toBeUndefined();
  });

  it("never changes the teacher's mark or the attempt's total, and the student sees none of it", async () => {
    const id = await submitted({ w1: "Hi Sam, party on Sunday." });
    const before = await getAttemptResult(db, alice, id);
    await enqueueDrafts(db, id, [w1], at(11));
    const { client } = fakeClient();
    await processOne(db, client, () => at(20));
    expect((await draftOf(id, w1))?.status).toBe("done");

    const after = await getAttemptResult(db, alice, id);
    expect(after).toEqual(before);
    expect(JSON.stringify(after)).not.toContain("写得不错");
    expect(after.items.find((i) => i.itemId === w1)).toMatchObject({ graded: false, feedback: null });
    const [row] = await db.select().from(responses).where(and(eq(responses.attemptId, id), eq(responses.itemId, w1)));
    expect(row).toMatchObject({ gradedAt: null, score: 0, feedback: null });
  });

  it("keeps the draft next to the teacher's mark once she saves one", async () => {
    const id = await submitted({ w1: "Hi Sam" });
    await enqueueDrafts(db, id, [w1], at(11));
    await processOne(db, fakeClient().client, () => at(20));
    expect(await countAttemptsWithDraftReadyByPaper(db)).toEqual(new Map([[paperId, 1]]));
    await gradeWriting(db, id, w1, { score: 5, feedback: "Great" }, at(30));
    expect(await draftOf(id, w1)).toMatchObject({ status: "done", score: 11 });
    expect(await countAttemptsWithDraftReadyByPaper(db)).toEqual(new Map());
  });
});

describe("loadDraftInput", () => {
  it("skips an attempt that was not submitted, an answer with no text, and one already marked", async () => {
    const open = await startAttempt(db, alice, { paperId, mode: "exam" }, T0);
    await saveResponse(db, alice, open, w1, { value: "Hi" }, at(1));
    expect(await loadDraftInput(db, { attemptId: open, itemId: w1 })).toEqual({ kind: "skip" });

    const id = await submitted({ w1: "Hi" });
    expect(await loadDraftInput(db, { attemptId: id, itemId: w2 })).toEqual({ kind: "skip" }); // blank
    expect(await loadDraftInput(db, { attemptId: id, itemId: w1 })).toMatchObject({ kind: "ready", max: 15, scored: true });
    await gradeWriting(db, id, w1, { score: 2, feedback: null }, at(15));
    expect(await loadDraftInput(db, { attemptId: id, itemId: w1 })).toEqual({ kind: "skip" });
  });
});

describe("requestDraft", () => {
  it("queues an answer again, replacing a failed draft", async () => {
    const id = await submitted({ w1: "Hi" });
    await enqueueDrafts(db, id, [w1], at(11));
    await db.update(writingAiDrafts).set({ status: "failed", tries: 2, error: "timeout" }).where(eq(writingAiDrafts.itemId, w1));
    await requestDraft(db, { attemptId: id, itemId: w1 }, at(40));
    expect(await draftOf(id, w1)).toMatchObject({ status: "pending", tries: 0, error: null });
  });

  it("queues an answer that never had a draft", async () => {
    const id = await submitted({ w2: "A story" });
    await requestDraft(db, { attemptId: id, itemId: w2 }, at(40));
    expect(await draftOf(id, w2)).toMatchObject({ status: "pending" });
  });

  it("refuses an answer there is nothing to draft for", async () => {
    const id = await submitted({ w1: "Hi" });
    await expect(requestDraft(db, { attemptId: id, itemId: w2 }, at(40))).rejects.toThrow("没有可预批的作答"); // blank
    await gradeWriting(db, id, w1, { score: 3, feedback: null }, at(15));
    await expect(requestDraft(db, { attemptId: id, itemId: w1 }, at(40))).rejects.toThrow("没有可预批的作答"); // marked
  });

  it("requeueDraft clears what an earlier draft held", async () => {
    const id = await submitted({ w1: "Hi" });
    await enqueueDrafts(db, id, [w1], at(11));
    await processOne(db, fakeClient().client, () => at(20));
    await requeueDraft(db, { attemptId: id, itemId: w1 }, at(50));
    expect(await draftOf(id, w1)).toMatchObject({ status: "pending", score: null, feedback: null, details: null, model: null });
  });
});

describe("the worker loop", () => {
  const waitFor = async (check: () => Promise<boolean>) => {
    for (let i = 0; i < 200; i++) {
      if (await check()) return;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error("timed out waiting");
  };

  it("works a queued draft as soon as it is woken, and stops when told", async () => {
    const id = await submitted({ w1: "Hi Sam" });
    const worker = createWorker({ getDb: async () => db, client: fakeClient().client, concurrency: 1, pollMs: 60_000, log: () => {} });
    worker.start();
    worker.start(); // harmless
    await new Promise((r) => setTimeout(r, 30)); // the loop is now asleep with an empty queue
    await enqueueDrafts(db, id, [w1], new Date());
    worker.wake();
    await waitFor(async () => (await draftOf(id, w1))?.status === "done");
    worker.stop();
  });

  it("keeps going after a pass fails", async () => {
    const id = await submitted({ w1: "Hi Sam" });
    await enqueueDrafts(db, id, [w1], new Date());
    let first = true;
    const log = vi.fn();
    const worker = createWorker({
      getDb: async () => {
        if (first) {
          first = false;
          throw new Error("database is down");
        }
        return db;
      },
      client: fakeClient().client,
      concurrency: 1,
      pollMs: 20,
      log,
    });
    worker.start();
    await waitFor(async () => (await draftOf(id, w1))?.status === "done");
    worker.stop();
    expect(log).toHaveBeenCalledWith("a pass failed", expect.any(Error));
  });
});
