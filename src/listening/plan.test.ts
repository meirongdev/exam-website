import { describe, expect, it } from "vitest";
import { DEFAULT_TIMING, planPart, planScript, PlanError, splitSentences, spokenWords, pauseSeconds, type Cue } from "./plan";
import { ListeningScript, type ScriptPart } from "./schema";

const say = (cues: Cue[]) => cues.flatMap((c) => (c.kind === "say" ? [`${c.role}: ${c.spoken}`] : []));
const shape = (cues: Cue[]) => cues.map((c) => (c.kind === "say" ? `${c.role}:${c.tag}` : `pause ${c.seconds}`));

function part(structure: "per-question" | "continuous", blocks: ScriptPart["blocks"], number = 1): ScriptPart {
  return ListeningScript.parse({ testNumber: null, parts: [{ number, structure, blocks }] }).parts[0];
}
const w = (text: string) => ({ speaker: "Woman", gender: "f" as const, text });
const m = (text: string) => ({ speaker: "Man", gender: "m" as const, text });

describe("planPart · per-question (each recording twice in a row)", () => {
  const p = part("per-question", [
    { question: null, example: true, turns: [w("Is this seat free?"), m("Yes, please sit down.")] },
    { question: 1, example: false, turns: [w("Where is the library?"), m("It's next to the bank.")] },
    { question: 2, example: false, turns: [m("What time is it?"), w("It's 4.30.")] },
  ]);
  const plan = planPart(p, null);

  it("opens with the Part, how often it plays and time to look", () => {
    expect(say(plan.cues).slice(0, 3)).toEqual([
      "narrator: Part one.",
      "narrator: You will hear each recording twice.",
      "narrator: You now have five seconds to look at Part one.",
    ]);
    expect(plan.cues[3]).toEqual({ kind: "pause", seconds: 5, tag: "look" });
  });

  it("plays the example once and every question twice, with its number first", () => {
    const spoken = say(plan.cues);
    expect(spoken.filter((s) => s.includes("Is this seat free?"))).toHaveLength(1);
    expect(spoken.filter((s) => s.includes("Where is the library?"))).toHaveLength(2);
    expect(spoken.filter((s) => s.includes("Here is an example."))).toHaveLength(1);
    expect(spoken.filter((s) => s === "narrator: Question one.")).toHaveLength(1);
    expect(spoken.filter((s) => s === "narrator: Question two.")).toHaveLength(1);
    expect(spoken.filter((s) => s === "narrator: Now listen again.")).toHaveLength(2); // not for the example
  });

  it("orders question 1 as: number, recording, pause, again, recording, pause", () => {
    const i = shape(plan.cues).indexOf("narrator:q1 intro");
    expect(shape(plan.cues).slice(i, i + 9)).toEqual([
      "narrator:q1 intro",
      "f1:q1 play 1 turn 1",
      "pause 0.5",
      "m1:q1 play 1 turn 2",
      "pause 3",
      "narrator:q1 again",
      "f1:q1 play 2 turn 1",
      "pause 0.5",
      "m1:q1 play 2 turn 2",
    ]);
  });

  it("reads numbers in the recording as words", () => {
    expect(say(plan.cues).some((s) => s === "f1: It's four thirty.")).toBe(true);
  });

  it("ends with the answer margin, the closing line and a silent tail", () => {
    expect(shape(plan.cues).slice(-3)).toEqual(["pause 5", "narrator:end", "pause 2"]);
    expect(say(plan.cues).at(-1)).toBe("narrator: That is the end of Part one.");
  });

  it("gives each speaker the same voice in both plays, and separates the sexes", () => {
    const roles = plan.cues.flatMap((c) => (c.kind === "say" && c.tag.startsWith("q2 play") ? [`${c.tag}=${c.role}`] : []));
    expect(roles).toEqual(["q2 play 1 turn 1=m1", "q2 play 1 turn 2=f1", "q2 play 2 turn 1=m1", "q2 play 2 turn 2=f1"]);
  });
});

describe("planPart · continuous (the whole recording twice)", () => {
  const p = part(
    "continuous",
    [
      { question: null, example: false, turns: [w("Hello, I'm Anna."), m("Hi Anna. Nice to meet you.")] },
      { question: null, example: false, turns: [w("The tour starts at 10.15.")] },
    ],
    3,
  );
  const plan = planPart(p, "You will hear two people talking about a trip.");

  it("includes the Part's context line and the plain wording for one recording", () => {
    expect(say(plan.cues).slice(0, 4)).toEqual([
      "narrator: Part three.",
      "narrator: You will hear two people talking about a trip.",
      "narrator: You will hear the recording twice.",
      "narrator: You now have twenty seconds to look at Part three.",
    ]);
  });

  it("plays everything once, then 'Now listen again', then everything again", () => {
    const s = say(plan.cues);
    const again = s.indexOf("narrator: Now listen again.");
    expect(s.filter((x) => x.includes("Nice to meet you"))).toHaveLength(2);
    expect(s.slice(again + 1).some((x) => x.includes("Hello, I'm Anna."))).toBe(true);
    expect(s.slice(0, again).filter((x) => x.includes("ten fifteen"))).toHaveLength(1);
  });

  it("keeps a speaker's voice across blocks", () => {
    const anna = plan.cues.filter((c) => c.kind === "say" && c.role !== "narrator" && c.spoken.includes("Anna"));
    expect(new Set(anna.map((c) => (c as { role: string }).role))).toEqual(new Set(["f1", "m1"]));
  });
});

describe("planPart · continuous with an example", () => {
  it("plays the example once, before the recording", () => {
    const p = part("continuous", [
      { question: null, example: true, turns: [w("This is the example.")] },
      { question: null, example: false, turns: [m("This is the recording.")] },
    ]);
    const s = say(planPart(p, null).cues);
    expect(s.filter((x) => x.includes("This is the example."))).toHaveLength(1);
    expect(s.filter((x) => x.includes("This is the recording."))).toHaveLength(2);
    expect(s.indexOf("f1: This is the example.")).toBeLessThan(s.indexOf("m1: This is the recording."));
  });
});

describe("voices", () => {
  it("gives two women two voices, and refuses a third", () => {
    const two = part("continuous", [
      { question: null, example: false, turns: [{ speaker: "Anna", gender: "f", text: "Hi." }, { speaker: "Beth", gender: "f", text: "Hello." }, { speaker: "Anna", gender: "f", text: "Bye." }] },
    ]);
    const roles = planPart(two, null).cues.flatMap((c) => (c.kind === "say" && c.role !== "narrator" && c.tag.startsWith("play 1") ? [c.role] : []));
    expect(roles).toEqual(["f1", "f2", "f1"]);

    const three = part("continuous", [
      { question: null, example: false, turns: ["Anna", "Beth", "Cara"].map((speaker) => ({ speaker, gender: "f" as const, text: "Hi." })) },
    ]);
    expect(() => planPart(three, null)).toThrow(PlanError);
  });

  it("tells speakers apart by name and sex, not by name alone", () => {
    const p = part("continuous", [{ question: null, example: false, turns: [{ speaker: "Sam", gender: "f", text: "One." }, { speaker: "Sam", gender: "m", text: "Two." }] }]);
    const roles = planPart(p, null).cues.flatMap((c) => (c.kind === "say" && c.role !== "narrator" && c.tag.startsWith("play 1") ? [c.role] : []));
    expect(roles).toEqual(["f1", "m1"]);
  });
});

describe("pauses and long turns", () => {
  it("turns [pause] inside a turn into a pause and does not say it", () => {
    const p = part("continuous", [{ question: null, example: false, turns: [w("Well [pause] I think so.")] }]);
    const cues = planPart(p, null).cues;
    expect(say(cues).filter((s) => s.startsWith("f1"))).toEqual(["f1: Well", "f1: I think so.", "f1: Well", "f1: I think so."]);
    expect(cues.some((c) => c.kind === "pause" && c.tag.endsWith("pause") && c.seconds === DEFAULT_TIMING.inTurnPause)).toBe(true);
  });

  it("cuts a long turn at sentence ends", () => {
    const long = Array.from({ length: 6 }, (_, i) => `This is sentence number ${i + 1} and it has ten words in it.`).join(" ");
    const chunks = splitSentences(long, 25);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.join(" ")).toBe(long);
    for (const c of chunks) expect(c.split(/\s+/).length).toBeLessThanOrEqual(25);
  });

  it("keeps one over-long sentence whole", () => {
    const one = Array.from({ length: 60 }, () => "word").join(" ") + ".";
    expect(splitSentences(one, 40)).toEqual([one]);
  });
});

describe("planScript", () => {
  it("plans every Part in order and measures them", () => {
    const script = ListeningScript.parse({
      testNumber: 1,
      parts: [
        { number: 2, structure: "continuous", blocks: [{ question: null, turns: [{ speaker: "Man", gender: "m", text: "Hello there." }] }] },
        { number: 1, structure: "per-question", blocks: [{ question: 1, turns: [{ speaker: "Man", gender: "m", text: "Hi." }] }] },
      ],
    });
    const plans = planScript(script, { 2: "You will hear a man." });
    expect(plans.map((p) => p.part)).toEqual([1, 2]);
    expect(spokenWords(plans[1])).toBeGreaterThan(10);
    expect(pauseSeconds(plans[1])).toBeGreaterThanOrEqual(DEFAULT_TIMING.lookSeconds.others + DEFAULT_TIMING.answerMargin + DEFAULT_TIMING.tail);
    expect(say(plans[1].cues)).toContain("narrator: You will hear a man.");
  });
});
