import { describe, expect, it } from "vitest";
import { applyKey, expandOptionalText, inferFormat, KEY_CONFLICT_NOTE, KeySheet } from "./key";
import { Item, type TestDocumentInput } from "@/schema/content";

const opts = (...keys: string[]) => keys.map((key) => ({ key, text: key.toLowerCase() }));

function draft(): TestDocumentInput {
  return {
    slug: "t",
    title: "T",
    source: { file: "t.pdf", pageCount: 2 },
    papers: [
      {
        kind: "reading_writing",
        durationMin: 60,
        parts: [
          {
            number: 1,
            instructions: "x",
            sourcePages: [1],
            items: [
              { number: 1, prompt: { type: "mcq", stem: "a", options: opts("A", "B", "C") }, answer: { kind: "choice", correct: "C" }, answerSource: "ai_suggested" },
              {
                number: 2,
                prompt: { type: "mcq", stem: "b", options: opts("A", "B", "C") },
                answer: { kind: "choice", correct: "A" },
                answerSource: "ai_suggested",
                needsReview: true,
                reviewNote: "AI 不确定此答案",
              },
            ],
          },
          {
            number: 5,
            instructions: "x",
            sourcePages: [1],
            stimulus: { kind: "text", body: "I got {{25}} early." },
            items: [{ number: 25, prompt: { type: "cloze_text" } }],
          },
          {
            number: 7,
            instructions: "x",
            sourcePages: [1],
            items: [{ number: 32, points: 0, prompt: { type: "writing", task: "story", minWords: 35 }, answer: { kind: "rubric", notes: "n" }, answerSource: "ai_suggested" }],
          },
        ],
      },
      {
        kind: "listening",
        durationMin: 30,
        parts: [
          {
            number: 2,
            instructions: "x",
            sourcePages: [2],
            stimulus: { kind: "text", body: "Time: {{6}}\nColour: {{7}}\nPrice: {{8}}" },
            items: [6, 7, 8].map((number) => ({ number, prompt: { type: "gap_text" } })),
          },
          {
            number: 5,
            instructions: "x",
            sourcePages: [2],
            stimulus: { kind: "options", options: opts("A", "B", "C", "D") },
            items: [{ number: 21, prompt: { type: "matching", stem: "kitchen" } }],
          },
        ],
      },
    ],
  };
}

function sheet(over: Partial<KeySheet> = {}): KeySheet {
  return KeySheet.parse({
    testNumber: 1,
    papers: [
      { kind: "reading_writing", answers: [{ number: 1, accepted: ["C"] }, { number: 2, accepted: ["a"] }, { number: 25, accepted: ["up"] }] },
      {
        kind: "listening",
        answers: [
          { number: 6, accepted: ["4.20", "twenty past four", "four twenty"] },
          { number: 7, accepted: ["blue"] },
          { number: 8, accepted: ["90", "ninety"] },
          { number: 21, accepted: ["D"] },
        ],
      },
    ],
    writing: [{ number: 32, modelAnswer: "One day, Jane…" }],
    ...over,
  });
}

const item = (doc: ReturnType<typeof applyKey>["doc"], kind: string, n: number) =>
  doc.papers.find((p) => p.kind === kind)!.parts.flatMap((p) => p.items).find((i) => i.number === n)!;

describe("applyKey", () => {
  it("fills every answer from the key with answerSource answer_key", () => {
    const { doc, issues, changes } = applyKey(draft(), sheet());
    expect(issues).toEqual([]);
    expect(changes).toHaveLength(8);
    expect(item(doc, "reading_writing", 1)).toMatchObject({ answer: { kind: "choice", correct: "C" }, answerSource: "answer_key" });
    expect(item(doc, "reading_writing", 25).answer).toEqual({ kind: "text", accepted: ["up"], format: "word" });
    expect(item(doc, "listening", 21).answer).toEqual({ kind: "choice", correct: "D" });
  });

  it("upper-cases choice letters and clears an AI-uncertainty flag the key settles", () => {
    const { doc } = applyKey(draft(), sheet());
    expect(item(doc, "reading_writing", 2)).toMatchObject({ answer: { correct: "A" }, needsReview: false, reviewNote: null });
  });

  it("keeps every accepted alternative and infers time/number formats for gap_text", () => {
    const { doc } = applyKey(draft(), sheet());
    expect(item(doc, "listening", 6).answer).toEqual({ kind: "text", accepted: ["4.20", "twenty past four", "four twenty"], format: "time" });
    expect(item(doc, "listening", 7).answer).toMatchObject({ format: "word" });
    expect(item(doc, "listening", 8).answer).toMatchObject({ accepted: ["90", "ninety"], format: "number" });
  });

  it("stores the writing model answer and keeps the rubric notes", () => {
    const { doc } = applyKey(draft(), sheet());
    expect(item(doc, "reading_writing", 32)).toMatchObject({
      answer: { kind: "rubric", notes: "n", modelAnswer: "One day, Jane…" },
      answerSource: "answer_key",
    });
  });

  it("flags a key answer that disagrees with the AI suggestion instead of trusting either silently", () => {
    const s = sheet();
    s.papers[0].answers[0].accepted = ["B"];
    const { doc, changes } = applyKey(draft(), s);
    expect(item(doc, "reading_writing", 1)).toMatchObject({ answer: { correct: "B" }, needsReview: true, reviewNote: KEY_CONFLICT_NOTE });
    expect(changes.find((c) => c.item === 1 && c.paper === "reading_writing")?.conflict).toBe(true);
  });

  it("rejects a letter that is not an option and leaves the item untouched", () => {
    const s = sheet();
    s.papers[0].answers[0].accepted = ["E"];
    const { doc, issues } = applyKey(draft(), s);
    expect(issues).toContainEqual(expect.objectContaining({ severity: "error", paper: "reading_writing", item: 1 }));
    expect(item(doc, "reading_writing", 1)).toMatchObject({ answer: { correct: "C" }, answerSource: "ai_suggested" });
  });

  it("rejects text for a choice question and several words for a one-word gap", () => {
    const s = sheet();
    s.papers[0].answers[0].accepted = ["the station"];
    s.papers[0].answers[2].accepted = ["get up"];
    const { issues } = applyKey(draft(), s);
    expect(issues.filter((i) => i.severity === "error").map((i) => i.item)).toEqual([1, 25]);
  });

  it("reports questions the key is missing and key answers the draft does not have", () => {
    const s = sheet();
    s.papers[1].answers = s.papers[1].answers.filter((a) => a.number !== 7);
    s.papers[1].answers.push({ number: 99, accepted: ["A"] });
    const { doc, issues } = applyKey(draft(), s);
    expect(issues).toContainEqual({ severity: "error", paper: "listening", item: 7, message: "no answer in the key" });
    expect(issues).toContainEqual(expect.objectContaining({ severity: "warning", paper: "listening", item: 99 }));
    expect(item(doc, "listening", 7).answer).toBeNull();
  });

  it("reports a paper the key does not cover", () => {
    const { issues } = applyKey(draft(), sheet({ papers: sheet().papers.slice(0, 1) }));
    expect(issues).toContainEqual({ severity: "error", paper: "listening", message: "key has no answers for this paper" });
  });

  it("does not mutate its input", () => {
    const d = draft();
    const before = JSON.stringify(d);
    applyKey(d, sheet());
    expect(JSON.stringify(d)).toBe(before);
  });
});

describe("expandOptionalText", () => {
  it.each([
    ["(al)though", ["although", "though"]],
    ["a (big) house", ["a big house", "a house"]],
    ["(the) (old) bus", ["the old bus", "the bus", "old bus", "bus"]],
    ["museum", ["museum"]],
    ["  twenty past four ", ["twenty past four"]],
  ])("%s → %j", (printed, accepted) => {
    expect([...expandOptionalText(printed)].sort()).toEqual([...accepted].sort());
  });

  it("never leaves brackets or empty answers behind", () => {
    expect(expandOptionalText("(oops")).toEqual(["(oops"]);
    expect(expandOptionalText("()")).toEqual([]);
  });

  it("is applied to typed answers, so the student's spelling is accepted and an AI suggestion is not flagged", () => {
    const d = draft();
    const gapItem = d.papers[0].parts.find((p) => p.number === 5)!.items[0];
    gapItem.answer = { kind: "text", accepted: ["although", "though"], format: "word" };
    gapItem.answerSource = "ai_suggested";
    const s = sheet();
    s.papers[0].answers = s.papers[0].answers.map((a) => (a.number === 25 ? { number: 25, accepted: ["but", "(al)though"] } : a));
    const { doc, changes } = applyKey(d, s);
    expect(item(doc, "reading_writing", 25).answer).toEqual({ kind: "text", accepted: ["but", "although", "though"], format: "word" });
    expect(changes.find((c) => c.item === 25)?.conflict).toBe(false);
  });
});

describe("inferFormat", () => {
  const gap = Item.parse({ number: 6, prompt: { type: "gap_text" } });
  const cloze = Item.parse({ number: 25, prompt: { type: "cloze_text" } });
  it.each([
    [["4.20", "twenty past four"], "time"],
    [["7:30 p.m."], "time"],
    [["90", "ninety"], "number"],
    [["12.50"], "time"],
    [["museum"], "word"],
  ] as const)("%j → %s", (accepted, format) => {
    expect(inferFormat(gap, [...accepted])).toBe(format);
  });
  it("is always word for cloze_text", () => {
    expect(inferFormat(cloze, ["90"])).toBe("word");
  });
});

describe("KeySheet", () => {
  it("rejects empty accepted lists and blank answers", () => {
    expect(KeySheet.safeParse({ testNumber: 1, papers: [{ kind: "listening", answers: [{ number: 1, accepted: [] }] }], writing: [] }).success).toBe(false);
    expect(KeySheet.safeParse({ testNumber: 1, papers: [{ kind: "listening", answers: [{ number: 1, accepted: ["  "] }] }], writing: [] }).success).toBe(false);
  });
});
