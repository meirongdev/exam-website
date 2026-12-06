import { describe, expect, it } from "vitest";
import { createMemoryDb } from "@/db";
import { TestDocument } from "@/schema/content";
import { insertTestDocument, loadTest, setPaperStatus, TestExistsError, updateItem, updatePart } from "./repository";

const doc = TestDocument.parse({
  slug: "sample",
  title: "Sample",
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
          items: [
            {
              number: 1,
              prompt: { type: "mcq", stem: "Q?", options: [{ key: "A", text: "a" }, { key: "B", text: "b" }] },
              answer: { kind: "choice", correct: "A" },
              answerSource: "ai_suggested",
            },
          ],
        },
      ],
    },
  ],
});

describe("repository", () => {
  it("round-trips a test document", async () => {
    const db = await createMemoryDb();
    const id = await insertTestDocument(db, doc, [{ page: 1, path: "p1.png", width: 10, height: 20 }]);
    const t = await loadTest(db, id);
    expect(t?.pages).toEqual([{ page: 1, path: "p1.png", width: 10, height: 20 }]);
    const item = t!.papers[0].parts[0].items[0];
    expect(item).toMatchObject({ number: 1, answer: { kind: "choice", correct: "A" }, answerSource: "ai_suggested" });
    expect(t!.papers[0].status).toBe("draft");
  });

  it("refuses to import the same slug twice", async () => {
    const db = await createMemoryDb();
    await insertTestDocument(db, doc, []);
    await expect(insertTestDocument(db, doc, [])).rejects.toBeInstanceOf(TestExistsError);
  });

  it("validates item updates against the schema", async () => {
    const db = await createMemoryDb();
    const id = await insertTestDocument(db, doc, []);
    const itemId = (await loadTest(db, id))!.papers[0].parts[0].items[0].id;

    const updated = await updateItem(db, itemId, { answer: { kind: "choice", correct: "B" }, answerSource: "admin" });
    expect(updated.answer).toEqual({ kind: "choice", correct: "B" });

    // A text answer on a choice question is rejected.
    await expect(updateItem(db, itemId, { answer: { kind: "text", accepted: ["x"], format: "word" } })).rejects.toThrow();
    // Changing the item type is rejected.
    await expect(updateItem(db, itemId, { prompt: { type: "cloze_text" } })).rejects.toThrow("item type cannot change");
  });

  it("updates parts and paper status", async () => {
    const db = await createMemoryDb();
    const id = await insertTestDocument(db, doc, []);
    const t = (await loadTest(db, id))!;
    await updatePart(db, t.papers[0].parts[0].id, {
      instructions: "New",
      context: "  ",
      stimulus: { kind: "text", title: null, body: "Body" },
      example: null,
    });
    await setPaperStatus(db, t.papers[0].id, "published");
    const after = (await loadTest(db, id))!;
    expect(after.papers[0].parts[0]).toMatchObject({ instructions: "New", context: null, stimulus: { kind: "text", body: "Body" } });
    expect(after.papers[0].status).toBe("published");
    expect(after.papers[0].publishedAt).toBeInstanceOf(Date);
  });
});
