import { describe, expect, it } from "vitest";
import { DEFAULT_WRITING_POINTS, gradeItem, scoreCounted, summarize, UngradableItemError, writingMax } from "./grade";
import { normalizeAnswer, normalizeBase } from "./normalize";
import type { Item } from "@/schema/content";

type G = Pick<Item, "prompt" | "answer" | "points">;

const mcq: G = {
  prompt: { type: "mcq", stem: "Q?", image: null, imageText: null, options: [
    { key: "A", text: "a" }, { key: "B", text: "b" }, { key: "C", text: "c" },
  ] },
  answer: { kind: "choice", correct: "B" },
  points: 1,
};

const word: G = {
  prompt: { type: "cloze_text" },
  answer: { kind: "text", accepted: ["to"], format: "word" },
  points: 1,
};

const time: G = {
  prompt: { type: "gap_text", label: "Time:", suffix: "p.m." },
  answer: { kind: "text", accepted: ["5.30"], format: "time" },
  points: 1,
};

describe("normalizeBase", () => {
  it("trims, collapses spaces, lowercases", () => {
    expect(normalizeBase("  Hello   World ")).toBe("hello world");
  });
  it("converts full-width characters", () => {
    expect(normalizeBase("ｔｏ")).toBe("to");
    expect(normalizeBase("１２")).toBe("12");
  });
  it("drops trailing punctuation (ASCII and CJK)", () => {
    expect(normalizeBase("to.")).toBe("to");
    expect(normalizeBase("to。")).toBe("to");
  });
  it("unifies curly apostrophes", () => {
    expect(normalizeBase("don’t")).toBe("don't");
  });
});

describe("normalizeAnswer formats", () => {
  it("number", () => {
    expect(normalizeAnswer("045", "number")).toBe("45");
    expect(normalizeAnswer(".5", "number")).toBe("0.5");
    expect(normalizeAnswer("1,200", "number")).toBe("1200");
  });
  it("time: separators, leading zeros, am/pm", () => {
    for (const v of ["5.30", "5:30", "05:30", "5.30pm", "5:30 p.m.", "5 . 30"]) {
      expect(normalizeAnswer(v, "time")).toBe("5:30");
    }
    expect(normalizeAnswer("7", "time")).toBe("7");
  });
  it("date: ordinals and filler words", () => {
    expect(normalizeAnswer("the 15th of May", "date")).toBe("15 may");
    expect(normalizeAnswer("15 May", "date")).toBe("15 may");
  });
  it("word: spelling is NOT fuzzed", () => {
    expect(normalizeAnswer("recieve", "word")).not.toBe(normalizeAnswer("receive", "word"));
  });
});

describe("gradeItem", () => {
  it("choice: correct / incorrect / case-insensitive", () => {
    expect(gradeItem(mcq, "B").status).toBe("correct");
    expect(gradeItem(mcq, "b").status).toBe("correct");
    expect(gradeItem(mcq, "A")).toEqual({ status: "incorrect", score: 0, max: 1 });
  });
  it("blank or missing is unanswered", () => {
    for (const v of [null, undefined, "", "   "]) {
      expect(gradeItem(mcq, v).status).toBe("unanswered");
      expect(gradeItem(word, v).status).toBe("unanswered");
    }
  });
  it("text: normalised comparison", () => {
    expect(gradeItem(word, " To ").status).toBe("correct");
    expect(gradeItem(word, "ｔｏ").status).toBe("correct");
    expect(gradeItem(word, "too").status).toBe("incorrect");
  });
  it("text: any accepted variant", () => {
    const multi: G = { ...word, answer: { kind: "text", accepted: ["grey", "gray"], format: "word" } };
    expect(gradeItem(multi, "Gray").status).toBe("correct");
    expect(gradeItem(multi, "grey").status).toBe("correct");
  });
  it("time format", () => {
    expect(gradeItem(time, "5:30 pm").status).toBe("correct");
    expect(gradeItem(time, "6:30").status).toBe("incorrect");
  });
  it("points are honoured", () => {
    expect(gradeItem({ ...mcq, points: 2 }, "B")).toEqual({ status: "correct", score: 2, max: 2 });
  });
  it("writing is manual and excluded from max", () => {
    const w: G = { prompt: { type: "writing", task: "Write", images: [], minWords: 25 }, answer: null, points: 0 };
    expect(gradeItem(w, "some text")).toEqual({ status: "manual", score: 0, max: 0 });
  });
  it("refuses to grade an auto item without a key", () => {
    expect(() => gradeItem({ ...mcq, answer: null }, "A")).toThrow(UngradableItemError);
  });
});

describe("summarize", () => {
  it("totals and percent", () => {
    const s = summarize([
      gradeItem(mcq, "B"),
      gradeItem(mcq, "A"),
      gradeItem(mcq, ""),
      gradeItem({ prompt: { type: "writing", task: "x", images: [], minWords: 25 }, answer: null, points: 0 }, "x"),
    ]);
    // The writing item is unmarked, so the total is objective only.
    expect(s).toEqual({
      score: 1,
      max: 3,
      percent: 33.3,
      correct: 1,
      incorrect: 1,
      unanswered: 1,
      manual: 1,
      writingPending: 1,
      writingScore: 0,
      writingMax: 0,
    });
  });
  it("percent is null when nothing is gradable", () => {
    expect(summarize([]).percent).toBeNull();
  });

  const marked = (score: number, max: number) => ({ status: "manual" as const, score, max, graded: true });
  const pending = { status: "manual" as const, score: 0, max: 0 };

  it("keeps writing out of the total until every writing item is marked", () => {
    const objective = [gradeItem(mcq, "B"), gradeItem(mcq, "A")];
    const some = summarize([...objective, marked(4, 5), pending]);
    expect(some).toMatchObject({ score: 1, max: 2, percent: 50, writingPending: 1, writingScore: 4, writingMax: 5 });
    const all = summarize([...objective, marked(4, 5), marked(3, 5)]);
    expect(all).toMatchObject({ score: 8, max: 12, percent: 66.7, writingPending: 0, writingScore: 7, writingMax: 10, manual: 2 });
  });
  it("a blank writing answer scored 0 counts as marked", () => {
    expect(summarize([gradeItem(mcq, "B"), marked(0, 5)])).toMatchObject({ score: 1, max: 6, writingPending: 0 });
  });
  it("without writing nothing changes", () => {
    expect(summarize([gradeItem(mcq, "B")])).toMatchObject({ score: 1, max: 1, percent: 100, manual: 0, writingPending: 0, writingMax: 0 });
  });
  it("scoreCounted drops writing only while something is pending", () => {
    expect(scoreCounted(marked(4, 5), 1)).toEqual({ score: 0, max: 0 });
    expect(scoreCounted(marked(4, 5), 0)).toEqual({ score: 4, max: 5 });
    expect(scoreCounted({ status: "correct", score: 1, max: 1 }, 2)).toEqual({ score: 1, max: 1 });
  });
});

describe("writingMax", () => {
  it("uses the item's points, or the default when it has none", () => {
    expect(writingMax({ points: 0 })).toBe(DEFAULT_WRITING_POINTS);
    expect(writingMax({ points: 8 })).toBe(8);
  });
});
