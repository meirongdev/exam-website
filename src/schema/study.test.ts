import { describe, expect, it } from "vitest";
import { countStudyBlanks, PartStudyMaterial, plainTextOfTurn, StudyDocument } from "./study";

const samplePart = {
  part: 1,
  scriptBlocks: [
    {
      label: "Question 1",
      question: 1,
      startSec: 5.5,
      endSec: 18.2,
      turns: [
        {
          speaker: "Boy",
          gender: "m" as const,
          startSec: 5.5,
          endSec: 11.0,
          segments: [
            { kind: "text" as const, text: "Let's meet at the " },
            { kind: "blank" as const, id: 1, answer: "station" },
            { kind: "text" as const, text: " at " },
            { kind: "blank" as const, id: 2, answer: "three thirty", accepted: ["3:30", "3.30"], format: "time" as const },
            { kind: "text" as const, text: "." },
          ],
        },
      ],
    },
  ],
  vocabulary: [{ term: "station", translation: "车站" }],
};

describe("study schema", () => {
  it("parses valid part study material and computes blank counts and plain text", () => {
    const parsed = PartStudyMaterial.parse(samplePart);
    expect(countStudyBlanks(parsed.scriptBlocks)).toBe(2);
    expect(plainTextOfTurn(parsed.scriptBlocks[0].turns[0])).toBe("Let's meet at the station at three thirty.");
  });

  it("rejects duplicate blank ids within the same part", () => {
    const dup = PartStudyMaterial.parse(samplePart);
    dup.scriptBlocks[0].turns[0].segments[3] = { kind: "blank", id: 1, answer: "park", format: "word" };
    const r = PartStudyMaterial.safeParse(dup);
    expect(r.success).toBe(false);
    if (!r.success) expect(r.error.issues[0].message).toContain("duplicate blank id 1");
  });

  it("rejects duplicate part numbers in a StudyDocument", () => {
    const r = StudyDocument.safeParse({
      slug: "sample-study",
      collection: "ket-listening-book",
      order: 1,
      label: "Part 1 · Test 1",
      parts: [samplePart, samplePart],
    });
    expect(r.success).toBe(false);
    if (!r.success) expect(r.error.issues[0].message).toContain("duplicate Part 1");
  });
});
