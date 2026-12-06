import { describe, expect, it } from "vitest";
import { checkPaper, gapNumbers, KET_LAYOUT, publishBlockers } from "./checks";
import { Paper, type Paper as PaperT } from "@/schema/content";

function mcqItem(number: number, extra: Record<string, unknown> = {}) {
  return {
    number,
    prompt: { type: "mcq", stem: `Q${number}`, options: ["A", "B", "C"].map((key) => ({ key, text: key })) },
    answer: { kind: "choice", correct: "A" },
    answerSource: "admin",
    ...extra,
  };
}

function rwPaper(mutate?: (p: PaperT) => void): PaperT {
  const paper = Paper.parse({
    kind: "reading_writing",
    durationMin: 60,
    parts: KET_LAYOUT.reading_writing.map((s) => ({
      number: s.part,
      instructions: "x",
      sourcePages: [1],
      items: Array.from({ length: s.to - s.from + 1 }, (_, i) =>
        s.part >= 6
          ? { number: s.from + i, points: 0, prompt: { type: "writing", task: "w", minWords: 25 } }
          : mcqItem(s.from + i),
      ),
    })),
  });
  mutate?.(paper);
  return paper;
}

describe("checkPaper", () => {
  it("accepts a complete KET reading & writing paper", () => {
    expect(checkPaper(rwPaper())).toEqual([]);
  });
  it("reports missing and misnumbered questions", () => {
    const p = rwPaper((p) => {
      p.parts[0].items.pop();
      p.parts = p.parts.filter((pt) => pt.number !== 7);
    });
    const msgs = checkPaper(p).map((i) => `${i.part}:${i.message}`);
    expect(msgs).toContain("1:questions are 1, 2, 3, 4, 5; expected 1–6");
    expect(msgs).toContain("7:part missing");
  });
  it("rejects a choice answer that is not an option", () => {
    const p = rwPaper((p) => {
      p.parts[0].items[0].answer = { kind: "choice", correct: "D" };
    });
    expect(checkPaper(p)[0].message).toMatch(/answer D is not one of the options/);
  });
  it("requires every cloze gap to appear in the text", () => {
    const p = rwPaper((p) => {
      p.parts[4].stimulus = { kind: "text", title: null, body: "a {{25}} b {{26}}" };
      p.parts[4].items = p.parts[4].items.map((i) => ({ ...i, prompt: { type: "cloze_text" }, answer: { kind: "text", accepted: ["to"], format: "word" } }));
    });
    const gaps = checkPaper(p).filter((i) => i.message.includes("not found"));
    expect(gaps.map((g) => g.item)).toEqual([27, 28, 29, 30]);
  });
  it("rejects multi-word answers for one-word gaps", () => {
    const p = rwPaper((p) => {
      p.parts[4].stimulus = { kind: "text", title: null, body: "{{25}} {{26}} {{27}} {{28}} {{29}} {{30}}" };
      p.parts[4].items = p.parts[4].items.map((i) => ({ ...i, prompt: { type: "cloze_text" }, answer: { kind: "text", accepted: ["grew up"], format: "word" } }));
    });
    expect(checkPaper(p).some((i) => i.message.includes("more than one word"))).toBe(true);
  });
});

describe("gapNumbers", () => {
  it("finds gaps in single and multiple texts", () => {
    expect(gapNumbers({ stimulus: { kind: "text", title: null, body: "x {{3}} y {{12}}" } } as never)).toEqual([3, 12]);
  });
});

describe("publishBlockers", () => {
  it("is empty for a fully confirmed paper", () => {
    expect(publishBlockers(rwPaper())).toEqual([]);
  });
  it("blocks unconfirmed AI answers, missing answers and review flags", () => {
    const p = rwPaper((p) => {
      p.parts[0].items[0].answerSource = "ai_suggested";
      p.parts[0].items[1].answer = null;
      p.parts[0].items[1].answerSource = null;
      p.parts[0].items[2].needsReview = true;
    });
    expect(publishBlockers(p).map((b) => `${b.item}:${b.message}`)).toEqual([
      "1:AI-suggested answer not yet confirmed",
      "2:no answer",
      "3:flagged for review",
    ]);
  });
  it("writing tasks never need an answer key", () => {
    const p = rwPaper((p) => {
      p.parts[5].items[0].answer = null;
    });
    expect(publishBlockers(p)).toEqual([]);
  });
  it("listening parts need audio", () => {
    const listening = Paper.parse({
      kind: "listening",
      durationMin: 30,
      parts: KET_LAYOUT.listening.map((s) => ({
        number: s.part,
        instructions: "x",
        sourcePages: [1],
        audioAsset: s.part === 1 ? "a.mp3" : null,
        items: Array.from({ length: s.to - s.from + 1 }, (_, i) => mcqItem(s.from + i)),
      })),
    });
    expect(publishBlockers(listening).map((b) => b.part)).toEqual([2, 3, 4, 5]);
  });
});
