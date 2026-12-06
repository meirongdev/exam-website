import { describe, expect, it } from "vitest";
import { gradeItem, summarize, UngradableItemError } from "./grade";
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
    expect(s).toEqual({ score: 1, max: 3, percent: 33.3, correct: 1, incorrect: 1, unanswered: 1, manual: 1 });
  });
  it("percent is null when nothing is auto-gradable", () => {
    expect(summarize([]).percent).toBeNull();
  });
});
