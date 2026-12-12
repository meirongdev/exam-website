import { describe, expect, it } from "vitest";
import { PartStudyMaterial } from "@/schema/study";
import { dictationBlankIds, gradeDictation, stripDictationAnswers } from "./dictation";

const blocks = PartStudyMaterial.parse({
  part: 1,
  scriptBlocks: [
    {
      label: "Question 1",
      question: 1,
      turns: [
        {
          speaker: "Woman",
          gender: "f",
          segments: [
            { kind: "text", text: "We'll visit the " },
            { kind: "blank", id: 1, answer: "library" },
            { kind: "text", text: " on " },
            { kind: "blank", id: 2, answer: "12th May", format: "date" },
            { kind: "text", text: " at " },
            { kind: "blank", id: 3, answer: "4.30", accepted: ["four thirty"], format: "time" },
            { kind: "text", text: ", it's " },
            { kind: "blank", id: 4, answer: "won't" },
            { kind: "text", text: " cost more than " },
            { kind: "blank", id: 5, answer: "15", format: "number" },
            { kind: "text", text: " pounds." },
          ],
        },
      ],
    },
  ],
  vocabulary: [],
}).scriptBlocks;

describe("dictation stripping", () => {
  it("strips every answer and accepted variant from student dictation blocks", () => {
    const stripped = stripDictationAnswers(blocks);
    const json = JSON.stringify(stripped);
    expect(json).not.toContain("library");
    expect(json).not.toContain("12th May");
    expect(json).not.toContain("four thirty");
    expect(json).not.toContain("won't");
    expect(stripped[0].turns[0].segments[1]).toEqual({ kind: "blank", id: 1, lengthHint: 7 });
    expect(dictationBlankIds(blocks)).toEqual([1, 2, 3, 4, 5]);
  });
});

describe("dictation grading", () => {
  it("accepts case/full-width/apostrophe/date/time/number/variant equivalents", () => {
    const res = gradeDictation(blocks, {
      "1": "  Ｌｉｂｒａｒｙ. ",
      "2": "the 12 of May",
      "3": "FOUR THIRTY",
      "4": "won’t",
      "5": "15.0",
    });
    expect(res.score).toBe(5);
    expect(res.maxScore).toBe(5);
    expect(res.percent).toBe(100);
    expect(res.correct).toBe(5);
    expect(res.incorrect).toBe(0);
    expect(res.unanswered).toBe(0);
  });

  it("distinguishes incorrect and unanswered blanks and reports expected spelling", () => {
    const res = gradeDictation(blocks, {
      "1": "libary",
      "2": "   ",
      "3": "4:30 p.m.",
    });
    expect(res.score).toBe(1);
    expect(res.maxScore).toBe(5);
    expect(res.percent).toBe(20);
    expect(res.blanks[1]).toEqual({ id: 1, status: "incorrect", yourAnswer: "libary", expected: "library" });
    expect(res.blanks[2]).toEqual({ id: 2, status: "unanswered", yourAnswer: null, expected: "12th May" });
    expect(res.blanks[3]).toEqual({ id: 3, status: "correct", yourAnswer: "4:30 p.m.", expected: "4.30" });
    expect(res.blanks[4].status).toBe("unanswered");
    expect(res.blanks[5].status).toBe("unanswered");
  });
});
