import { describe, expect, it } from "vitest";
import type { ManifestPart } from "./manifest";
import { qaVerdict, questionTimes, renderCheckReport, renderQaReport, totalMinutes } from "./report";
import type { ClipQa, Job, PartChecks } from "./stages";

const job = (spoken: string, tag = "Part 1 q1 play 1 turn 1"): Job => ({ key: "k".repeat(40), role: "f1", model: "m", voice: "v", spoken, tags: [tag] });
const clip = (level: "ok" | "check" | "bad", spoken = "hello there"): ClipQa => ({ job: job(spoken), heard: level === "ok" ? spoken : "something else", comparison: { words: 2, errors: level === "ok" ? 0 : 2, wer: 0, level }, error: null });
const span = (tag: string, role: string, start: number, end: number) => ({ tag, role, text: "words", start, end });
const spans = [
  span("open", "narrator", 0, 2),
  span("q1 play 1 turn 1", "f1", 10, 12),
  span("q1 play 1 turn 1", "f1", 12.5, 14), // a second chunk of the same turn
  span("q1 play 2 turn 1", "f1", 20, 22),
  span("q2 play 1 turn 1", "m1", 40, 42),
  span("q2 play 2 turn 1", "m1", 50, 52),
];
const part = (n: number, seconds: number, s = spans): ManifestPart => ({ part: n, file: `audio/part-${n}.mp3`, bytes: 1_500_000, sha256: "a".repeat(64), seconds, words: 100, spans: s });
const checks = (part: number, problems: PartChecks["problems"] = []): PartChecks => ({ part, problems, loudness: { integrated: -19.1, truePeak: -2.3 }, longestStall: 0.8, decodedSeconds: 60 });

describe("questionTimes", () => {
  it("gives the first start of each play of each question", () => {
    expect(questionTimes(spans)).toEqual([
      { label: "Question 1", starts: [10, 20] },
      { label: "Question 2", starts: [40, 50] },
    ]);
  });

  it("gives the plays of a Part that is one recording", () => {
    const rows = questionTimes([
      span("play 1 block 1 turn 1", "m1", 30, 35),
      span("play 1 block 2 turn 1", "m1", 40, 45),
      span("play 2 block 1 turn 1", "m1", 100, 105),
    ]);
    expect(rows).toEqual([{ label: "Whole recording", starts: [30, 100] }]);
  });
});

describe("renderCheckReport", () => {
  it("says what must be fixed first", () => {
    const text = renderCheckReport("t", [
      { severity: "note", part: 1, question: 2, message: "picture question" },
      { severity: "error", part: 3, question: 14, message: "the model answers B, the key says C" },
    ], { parts: 5, modelChecked: [3, 4] });
    expect(text).toMatch(/1 problem\(s\) to fix/);
    expect(text.indexOf("Must fix")).toBeLessThan(text.indexOf("Cannot be checked automatically"));
    expect(text).toContain("Part 3 q14: the model answers B, the key says C");
  });

  it("says when all is well", () => {
    expect(renderCheckReport("t", [], { parts: 5, modelChecked: [] })).toMatch(/No disagreement/);
  });
});

describe("qaVerdict", () => {
  it("counts red from bad cues, failed cues and error problems; yellow from the rest", () => {
    const v = qaVerdict({
      clips: [clip("ok"), clip("check"), clip("bad"), { ...clip("ok"), comparison: null, error: "boom" }],
      checks: [checks(1, [{ severity: "error", part: 1, message: "x" }, { severity: "warning", part: 1, message: "y" }])],
    });
    expect(v).toEqual({ red: 3, yellow: 2 });
  });
});

describe("totalMinutes", () => {
  it("adds the time between Parts", () => {
    expect(totalMinutes([part(1, 300), part(2, 300), part(3, 300)], 30)).toBeCloseTo((900 + 60) / 60);
    expect(totalMinutes([], 30)).toBe(0);
  });
});

describe("renderQaReport", () => {
  const input = { slug: "t", asrModel: "asr", clips: [clip("ok"), clip("bad", "pipe | char\nnewline")], checks: [checks(1)], parts: [part(1, 600), part(2, 600), part(3, 600)], durationMin: 30, betweenParts: 30 };

  it("leads with the verdict and lists only the cues that need a look", () => {
    const text = renderQaReport(input);
    expect(text).toMatch(/✗ 1 red/);
    expect(text).toContain("pipe \\| char newline"); // a table cell survives | and newlines
    expect(text).not.toContain("| ✓ |");
  });

  it("compares the total with the time the test allows", () => {
    expect(renderQaReport(input)).toMatch(/31\.0 min including 30 s between Parts/);
    expect(renderQaReport(input)).toMatch(/1\.0 min over/);
    expect(renderQaReport({ ...input, parts: [part(1, 600)], durationMin: 30 })).toMatch(/to spare/);
    expect(renderQaReport({ ...input, durationMin: null })).not.toMatch(/allows/);
  });

  it("has the question times for jumping to them", () => {
    expect(renderQaReport(input)).toContain("Part 1: Q1 0:10 / 0:20 · Q2 0:40 / 0:50");
  });

  it("is green when nothing is red", () => {
    const text = renderQaReport({ ...input, clips: [clip("ok")] });
    expect(text).toMatch(/✓ no red/);
    expect(text).toMatch(/## Cues to look at\n\nNone\./);
  });
});
