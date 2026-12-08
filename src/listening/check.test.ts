import { describe, expect, it } from "vitest";
import type { KeySheet } from "@/ingest/key";
import type { LlmClient } from "@/llm/client";
import { TestDocument } from "@/schema/content";
import { answerFromTranscript, checkGapAnswers, checkStructure, compareWithKey, modelQuestions, renderTranscript } from "./check";
import { ListeningScript } from "./schema";

const opt = (keys: string[]) => keys.map((key) => ({ key, text: `option ${key}` }));
const mcq = (number: number, stem: string, correct: string) => ({ number, prompt: { type: "mcq" as const, stem, options: opt(["A", "B", "C"]) }, answer: { kind: "choice" as const, correct }, answerSource: "answer_key" as const });

// An invented test: Part 1 pictures, Part 2 gaps, Part 3 multiple choice, Part 5 matching.
const doc = TestDocument.parse({
  slug: "t",
  title: "T",
  source: { file: "t.pdf", pageCount: 1 },
  papers: [
    {
      kind: "listening",
      durationMin: 30,
      parts: [
        { number: 1, instructions: "x", sourcePages: [1], items: [1, 2].map((n) => ({ number: n, prompt: { type: "mcq_image", stem: "Where?", options: opt(["A", "B", "C"]).map((o) => ({ key: o.key, image: { page: 1, x: 0, y: 0, w: 0.1, h: 0.1 } })) } })) },
        {
          number: 2,
          instructions: "x",
          sourcePages: [1],
          items: [
            { number: 3, prompt: { type: "gap_text", label: "Time:" } },
            { number: 4, prompt: { type: "gap_text", label: "Name:" } },
          ],
        },
        { number: 3, instructions: "x", sourcePages: [1], items: [mcq(5, "Where do they meet?", "B")] },
        {
          number: 5,
          instructions: "x",
          sourcePages: [1],
          stimulus: { kind: "options", options: [{ key: "A", text: "garden" }, { key: "B", text: "kitchen" }, { key: "C", text: "bedroom" }] },
          items: [{ number: 6, prompt: { type: "matching", stem: "lamp" } }],
        },
      ],
    },
  ],
});

const key = (answers: Record<number, string[]>): KeySheet => ({
  testNumber: 1,
  papers: [{ kind: "listening", answers: Object.entries(answers).map(([number, accepted]) => ({ number: Number(number), accepted })) }],
  writing: [],
});
const turns = (...lines: string[]) => lines.map((text, i) => ({ speaker: i % 2 ? "Man" : "Woman", gender: i % 2 ? ("m" as const) : ("f" as const), text }));

const script = ListeningScript.parse({
  testNumber: 1,
  parts: [
    { number: 1, structure: "per-question", blocks: [{ question: 1, turns: turns("Where is it?", "Here.") }, { question: 2, turns: turns("And now?", "There.") }] },
    { number: 2, structure: "continuous", blocks: [{ question: null, turns: turns("The tour starts at 4.20.", "My name is Hawkins.") }] },
    { number: 3, structure: "continuous", blocks: [{ question: null, turns: turns("Shall we meet in the cafe?", "No, the library.") }] },
    { number: 5, structure: "continuous", blocks: [{ question: null, turns: turns("The lamp goes in the kitchen.", "Good.") }] },
  ],
});

describe("checkStructure", () => {
  it("accepts a transcript that has the shape of the test", () => {
    expect(checkStructure(script, doc)).toEqual([]);
  });

  it("reports a missing Part, a Part that is not in the test, and only an example", () => {
    const missing = ListeningScript.parse({ testNumber: 1, parts: script.parts.filter((p) => p.number !== 3) });
    expect(checkStructure(missing, doc)).toEqual([{ severity: "error", part: 3, message: "no transcript for this Part" }]);

    const extra = ListeningScript.parse({ testNumber: 1, parts: [...script.parts, { number: 9, structure: "continuous", blocks: [{ question: null, turns: turns("Hi.") }] }] });
    expect(checkStructure(extra, doc).map((p) => [p.severity, p.part])).toEqual([["warning", 9]]);

    const onlyExample = ListeningScript.parse({ testNumber: 1, parts: [...script.parts.filter((p) => p.number !== 3), { number: 3, structure: "continuous", blocks: [{ question: null, example: true, turns: turns("Hi.") }] }] });
    expect(checkStructure(onlyExample, doc).some((p) => p.part === 3 && p.message.includes("only an example"))).toBe(true);
  });

  it("wants a recording for every question where the Part is split by question", () => {
    const short = ListeningScript.parse({
      testNumber: 1,
      parts: [{ number: 1, structure: "per-question", blocks: [{ question: 1, turns: turns("Hi.") }, { question: 7, turns: turns("Hi.") }] }, ...script.parts.filter((p) => p.number !== 1)],
    });
    const problems = checkStructure(short, doc);
    expect(problems).toContainEqual({ severity: "error", part: 1, question: 2, message: "no recording for this question" });
    expect(problems).toContainEqual({ severity: "error", part: 1, question: 7, message: "a recording for a question the Part does not have" });
  });

  it("refuses text the model marked as unreadable, since normalizing would silently drop it", () => {
    const unclear = ListeningScript.parse({ testNumber: 1, parts: [...script.parts.filter((p) => p.number !== 3), { number: 3, structure: "continuous", blocks: [{ question: null, turns: turns("Shall we meet at [unclear]?") }] }] });
    expect(checkStructure(unclear, doc)).toContainEqual({ severity: "error", part: 3, message: expect.stringContaining("[unclear]") });
  });

  it("warns about one name that is both a woman and a man", () => {
    const odd = ListeningScript.parse({ testNumber: 1, parts: [...script.parts.filter((p) => p.number !== 3), { number: 3, structure: "continuous", blocks: [{ question: null, turns: [{ speaker: "Sam", gender: "f", text: "Hi." }, { speaker: "Sam", gender: "m", text: "Hello." }] }] }] });
    expect(checkStructure(odd, doc).some((p) => p.severity === "warning" && p.message.includes('"sam"'))).toBe(true);
  });
});

describe("checkGapAnswers", () => {
  it("passes when each answer is said, in any of the accepted forms", () => {
    expect(checkGapAnswers(script, doc, key({ 3: ["4.20", "twenty past four", "four twenty"], 4: ["Hawkins"] }))).toEqual([]);
  });

  it("finds an answer that is not in the transcript", () => {
    const problems = checkGapAnswers(script, doc, key({ 3: ["4.20"], 4: ["Hopkins"] }));
    expect(problems).toEqual([{ severity: "error", part: 2, question: 4, message: "the key's answer (Hopkins) is not said in the transcript" }]);
  });

  it("matches a number written as digits against the words that are spoken", () => {
    const spoken = ListeningScript.parse({ testNumber: 1, parts: [{ number: 2, structure: "continuous", blocks: [{ question: null, turns: turns("It costs seventeen pounds fifty.", "H-A-W-K-I-N-S.") }] }] });
    expect(checkGapAnswers(spoken, doc, key({ 3: ["£17.50"], 4: ["Hawkins"] }))).toEqual([]);
  });

  const gapScript = (...lines: string[]) => ListeningScript.parse({ testNumber: 1, parts: [{ number: 2, structure: "continuous", blocks: [{ question: null, turns: turns(...lines) }] }] });

  it("does not let an article and a one-letter word run together as a spelling (\"a U-turn\")", () => {
    expect(checkGapAnswers(gapScript("A U-turn is wrong here.", "Hawkins."), doc, key({ 3: ["U-turn"], 4: ["Hawkins"] }))).toEqual([]);
  });

  it("matches a price without a currency sign against the spoken pounds and pence", () => {
    expect(checkGapAnswers(gapScript("The ticket is six pounds thirty.", "Hawkins."), doc, key({ 3: ["6.30"], 4: ["Hawkins"] }))).toEqual([]);
  });

  it("matches a phone number against digits said one by one, with a double", () => {
    expect(checkGapAnswers(gapScript("Ring 0-double 8-5, 4-1-2-9.", "Hawkins."), doc, key({ 3: ["0885 4129"], 4: ["Hawkins"] }))).toEqual([]);
    expect(checkGapAnswers(gapScript("Ring 0-double 8-5, 4-1-2-8.", "Hawkins."), doc, key({ 3: ["0885 4129"], 4: ["Hawkins"] }))).toEqual([
      { severity: "error", part: 2, question: 3, message: "the key's answer (0885 4129) is not said in the transcript" },
    ]);
  });

  it("matches a price that does not look like a time (4.99) against pounds and pence", () => {
    expect(checkGapAnswers(gapScript("The cap costs four pounds ninety-nine.", "Hawkins."), doc, key({ 3: ["4.99"], 4: ["Hawkins"] }))).toEqual([]);
  });

  it("finds a date whose month is said after a range (from the 3rd to the 9th of May)", () => {
    const said = (line: string, answer: string) => checkGapAnswers(gapScript(line, "Hawkins."), doc, key({ 3: [answer, answer.replace(/^(\d+)\((\w+)\) (\w+)$/, "$3 $1($2)")], 4: ["Hawkins"] }));
    expect(said("The fair is open from the 3rd to the 9th of May.", "3(rd) May")).toEqual([]);
    expect(said("The fair is open on May the 3rd.", "3(rd) May")).toEqual([]);
    expect(said("The fair is open from the 4th to the 9th of May.", "3(rd) May")[0]).toMatchObject({ severity: "error", question: 3 });
    expect(said("The fair is open on the 3rd of June.", "3(rd) May")[0]).toMatchObject({ severity: "error", question: 3 });
  });

  it("matches a time written as digits against the way it is said (half past, quarter to, five past)", () => {
    const said = (...times: string[]) => checkGapAnswers(gapScript(`You must be here ${times[0]} on Tuesday.`, `Then ${times[1]}.`), doc, key({ 3: [times[2]], 4: [times[3]] }));
    expect(said("at half past seven", "at quarter to eight", "7.30", "7.45")).toEqual([]);
    expect(said("at quarter past nine", "at five past ten", "9.15", "10.05")).toEqual([]);
    expect(said("at twenty five to ten", "at ten to twelve", "9.35", "11.50")).toEqual([]);
    expect(said("at half past seven", "at quarter to eight", "7.15", "7.45")[0]).toMatchObject({ severity: "error", question: 3 });
  });

  it("only warns when the recording says a shorter form of the answer (photo / photograph): the page may print it that way", () => {
    expect(checkGapAnswers(gapScript("Send it with a photo to us.", "Hawkins."), doc, key({ 3: ["photograph"], 4: ["Hawkins"] }))).toEqual([
      { severity: "warning", part: 2, question: 3, message: "the key's answer (photograph) is not said as such; the recording says \"photo\"" },
    ]);
    // a different word that merely starts alike is still an error
    expect(checkGapAnswers(gapScript("Send it with a phone to us.", "Hawkins."), doc, key({ 3: ["photograph"], 4: ["Hawkins"] }))[0].severity).toBe("error");
  });

  it("matches an optional letter written in brackets, and warns when the key has nothing to look for", () => {
    const although = ListeningScript.parse({ testNumber: 1, parts: [{ number: 2, structure: "continuous", blocks: [{ question: null, turns: turns("It was cold although sunny.", "Hawkins.") }] }] });
    expect(checkGapAnswers(although, doc, key({ 3: ["(al)though"], 4: ["Hawkins"] }))).toEqual([]);
    expect(checkGapAnswers(script, doc, key({ 4: ["Hawkins"] }))).toEqual([{ severity: "warning", part: 2, question: 3, message: "no answer in the key to look for" }]);
  });
});

describe("answering from the transcript", () => {
  const part3 = script.parts.find((p) => p.number === 3)!;
  const docPart = (n: number) => doc.papers[0].parts.find((p) => p.number === n)!;
  const fake = (reply: unknown): LlmClient => ({ description: "fake", model: "fake", parse: async () => reply as never });

  it("lists only the questions that words can settle", () => {
    expect(modelQuestions(docPart(1))).toEqual([]);
    expect(modelQuestions(docPart(3))[0]).toMatchObject({ number: 5, keys: ["A", "B", "C"] });
    expect(modelQuestions(docPart(5))[0]).toMatchObject({ number: 6, keys: ["A", "B", "C"] });
    expect(modelQuestions(docPart(5))[0].text).toContain("B kitchen"); // the shared options are listed
  });

  it("labels the recordings for the model", () => {
    expect(renderTranscript(script.parts[0])).toContain("### Recording for question 2\nWoman: And now?");
    expect(renderTranscript(part3)).toContain("### Recording, section 1");
  });

  it("keeps only valid option letters, and null when the model cannot decide", async () => {
    const answers = await answerFromTranscript(fake({ answers: [{ number: 5, choice: " b " }, { number: 99, choice: "A" }] }), "sys", part3, docPart(3), null);
    expect([...answers]).toEqual([[5, "B"]]);
    const unsure = await answerFromTranscript(fake({ answers: [{ number: 5, choice: "Z" }] }), "sys", part3, docPart(3), null);
    expect([...unsure]).toEqual([[5, null]]);
  });

  it("does not call the model for a Part with only picture questions", async () => {
    const never: LlmClient = { description: "x", model: "x", parse: async () => { throw new Error("called"); } };
    expect((await answerFromTranscript(never, "sys", script.parts[0], docPart(1), null)).size).toBe(0);
  });

  it("compares with the key: agreement is silent, disagreement is an error, no decision is a warning", () => {
    const k = key({ 5: ["B"], 6: ["B"] });
    expect(compareWithKey(3, new Map([[5, "B"]]), k, docPart(3).items)).toEqual([]);
    expect(compareWithKey(3, new Map([[5, "C"]]), k, docPart(3).items)).toEqual([{ severity: "error", part: 3, question: 5, message: "from the transcript the model answers C, the key says B" }]);
    expect(compareWithKey(5, new Map([[6, null]]), k, docPart(5).items)[0]).toMatchObject({ severity: "warning", question: 6 });
    expect(compareWithKey(1, new Map(), k, docPart(1).items).map((p) => p.severity)).toEqual(["note", "note"]);
  });
});
