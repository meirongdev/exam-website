import { describe, expect, it } from "vitest";
import { ListeningScript } from "@/listening/schema";
import type { ManifestPart } from "./manifest";
import { renderSrt, renderTranscript, renderVtt, subtitleCues, timestamp } from "./subtitles";

const entry = (spans: ManifestPart["spans"]): ManifestPart => ({ part: 1, file: "audio/part-1.mp3", bytes: 1, sha256: "a".repeat(64), seconds: 60, words: 10, spans });
const spans: ManifestPart["spans"] = [
  { tag: "open", role: "narrator", text: "Part one.", start: 0.1, end: 1.2 },
  { tag: "look", role: null, text: null, start: 1.2, end: 6.2 },
  { tag: "q1 play 1 turn 1", role: "f1", text: "Is it Tom & Jerry's <house>?", start: 6.2, end: 8.5 },
  { tag: "q1 play 1 turn 2", role: "m2", text: "No,   it\nisn't.", start: 9, end: 3661.0004 },
];

describe("timestamp", () => {
  it("is hours, minutes, seconds and milliseconds, with the separator the format wants", () => {
    expect(timestamp(0, ".")).toBe("00:00:00.000");
    expect(timestamp(75.25, ",")).toBe("00:01:15,250");
    expect(timestamp(3661.0004, ".")).toBe("01:01:01.000");
    expect(timestamp(59.9996, ".")).toBe("00:01:00.000"); // rounded once, no 60 seconds
    expect(timestamp(-1, ".")).toBe("00:00:00.000");
  });
});

describe("subtitleCues", () => {
  it("has a cue for every spoken span and none for pauses, with the words tidied to one line", () => {
    const cues = subtitleCues(entry(spans));
    expect(cues.map((c) => [c.role, c.text])).toEqual([["narrator", "Part one."], ["f1", "Is it Tom & Jerry's <house>?"], ["m2", "No, it isn't."]]);
  });

  it("refuses a span without words (an audio.json from before subtitles)", () => {
    expect(() => subtitleCues(entry([{ tag: "open", role: "narrator", text: null, start: 0, end: 1 }]))).toThrow(/run build again/);
  });
});

describe("renderVtt", () => {
  const vtt = renderVtt(entry(spans));
  it("is WebVTT with the speaker as a voice tag and the text escaped", () => {
    expect(vtt.startsWith("WEBVTT\n\n1\n00:00:00.100 --> 00:00:01.200\n<v Narrator>Part one.\n\n2\n")).toBe(true);
    expect(vtt).toContain("<v Woman>Is it Tom &amp; Jerry's &lt;house&gt;?");
    expect(vtt).toContain("<v Man 2>No, it isn't.");
    expect(vtt.endsWith("\n")).toBe(true);
    expect(vtt).not.toMatch(/\n\n\n/);
  });
});

describe("renderSrt", () => {
  it("is numbered cues with comma milliseconds and the speaker in front", () => {
    const srt = renderSrt(entry(spans));
    expect(srt.startsWith("1\n00:00:00,100 --> 00:00:01,200\nNarrator: Part one.\n\n2\n00:00:06,200 --> 00:00:08,500\nWoman: Is it Tom & Jerry's <house>?")).toBe(true);
    expect(srt.split("\n\n")).toHaveLength(3);
  });
});

describe("renderTranscript", () => {
  const script = ListeningScript.parse({
    testNumber: 3,
    parts: [
      { number: 2, structure: "continuous", blocks: [{ question: null, turns: [{ speaker: "Richard", gender: "m", text: "Hello   there." }] }] },
      {
        number: 1,
        structure: "per-question",
        blocks: [
          { question: null, example: true, turns: [{ speaker: "Woman", gender: "f", text: "Hi." }] },
          { question: 1, turns: [{ speaker: "Woman", gender: "f", text: "Where?" }, { speaker: "Man", gender: "m", text: "There." }] },
        ],
      },
    ],
  });

  it("lists the Parts in order, each recording under its label, each turn with the speaker", () => {
    expect(renderTranscript("demo", script)).toBe(
      [
        "Listening transcript · demo · Test 3",
        "",
        "Part 1 (one recording per question)",
        "",
        "Example",
        "  Woman (f): Hi.",
        "",
        "Question 1",
        "  Woman (f): Where?",
        "  Man (m): There.",
        "",
        "Part 2 (one recording, played twice)",
        "",
        "Recording",
        "  Richard (m): Hello there.",
        "",
      ].join("\n"),
    );
  });
});
