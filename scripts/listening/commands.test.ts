import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { LlmClient } from "@/llm/client";
import { VoicesConfig } from "@/listening/voices";
import { allCommand, archiveCommand, auditionCommand, buildCommand, checkCommand, extractCommand, planCommand, qaCommand, synthCommand, type Tools } from "./commands";
import { layout, type Layout } from "./layout";
import { collectJobs } from "./stages";
import { fakeCodec, fakeSpeech, fakeTranscriber, samplesOf, type FakeSpeech } from "./testkit";

// An invented test: Part 1 pictures, Part 2 gaps, Part 3 multiple choice. Nothing from a real paper.
const opt = (keys: string[]) => keys.map((key) => ({ key, text: `option ${key}` }));
const testJson = {
  slug: "demo",
  title: "Demo",
  source: { file: "demo.pdf", pageCount: 1 },
  papers: [
    {
      kind: "listening",
      durationMin: 30,
      parts: [
        { number: 1, instructions: "x", context: "You will hear two people talking.", sourcePages: [1], items: [1].map((n) => ({ number: n, prompt: { type: "mcq_image", stem: "Where?", options: opt(["A", "B", "C"]).map((o) => ({ key: o.key, image: { page: 1, x: 0, y: 0, w: 0.1, h: 0.1 } })) } })) },
        { number: 2, instructions: "x", sourcePages: [1], items: [{ number: 2, prompt: { type: "gap_text", label: "Time:" } }] },
        { number: 3, instructions: "x", sourcePages: [1], items: [{ number: 3, prompt: { type: "mcq", stem: "Where do they meet?", options: opt(["A", "B", "C"]) }, answer: { kind: "choice", correct: "B" }, answerSource: "answer_key" }] },
      ],
    },
  ],
};
const keyJson = { testNumber: 1, papers: [{ kind: "listening", answers: [{ number: 2, accepted: ["4.20"] }, { number: 3, accepted: ["B"] }] }], writing: [] };
const turns = (...lines: string[]) => lines.map((text, i) => ({ speaker: i % 2 ? "Man" : "Woman", gender: i % 2 ? "m" : "f", text }));
const scriptJson = {
  testNumber: 1,
  parts: [
    { number: 1, structure: "per-question", blocks: [{ question: 1, turns: turns("Where is the library?", "Next to the bank.") }] },
    { number: 2, structure: "continuous", blocks: [{ question: null, turns: turns("The tour starts at 4.20.", "Thank you.") }] },
    { number: 3, structure: "continuous", blocks: [{ question: null, turns: turns("Shall we meet in the cafe?", "No, in the library.") }] },
  ],
};

const voices = VoicesConfig.parse({ version: 1, roles: { narrator: { voice: "N" }, f1: { voice: "F" }, f2: { voice: "F2" }, m1: { voice: "M" }, m2: { voice: "M2" } } });

let root: string;
let L: Layout;
const logs: string[] = [];

function tools(over: Partial<Omit<Tools, "speech">> & { speech?: () => FakeSpeech } = {}): Omit<Tools, "speech"> & { speech: () => FakeSpeech } {
  const speech = fakeSpeech();
  return {
    codec: fakeCodec(),
    render: () => [{ page: 1, png: Buffer.from("png"), width: 1, height: 1 }],
    speech: () => speech,
    transcriber: () => fakeTranscriber(() => ""),
    llm: () => {
      throw new Error("no model in this test");
    },
    models: () => ({ primary: "tts", secondary: null }),
    voices: () => voices,
    storeLabel: () => "test store",
    log: (l) => logs.push(l),
    ...over,
  };
}

const write = (file: string, data: unknown) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data));
};

const assetsBefore = process.env.ASSETS_DIR;
beforeEach(() => {
  logs.length = 0;
  root = fs.mkdtempSync(path.join(os.tmpdir(), "listening-cmd-"));
  process.env.ASSETS_DIR = path.join(root, "store"); // where `archive` writes
  L = layout("demo", root);
  write(L.document, testJson);
  write(L.keySheet, keyJson);
  write(L.script, scriptJson);
});
afterEach(() => {
  if (assetsBefore === undefined) delete process.env.ASSETS_DIR;
  else process.env.ASSETS_DIR = assetsBefore;
  fs.rmSync(root, { recursive: true, force: true });
});

/** The recognizer hears exactly what was said (found by the name of the cache file it is given). */
function perfectAsr(t: Tools) {
  const said = new Map(collectJobs(readPlansForTest(), voices, t.models()).map((j) => [`${j.key}.mp3`, j.spoken]));
  return fakeTranscriber(async (_audio, filename) => said.get(filename) ?? "");
}
const readPlansForTest = () =>
  fs.readdirSync(L.planDir).map((f) => {
    const p = JSON.parse(fs.readFileSync(path.join(L.planDir, f), "utf8"));
    return { part: p.part as number, cues: p.cues };
  });

describe("plan", () => {
  it("writes a plan file for each Part, and says how long each is", () => {
    const r = planCommand(L, tools(), {});
    expect(r.ok).toBe(true);
    expect(fs.readdirSync(L.planDir).sort()).toEqual(["part-1.json", "part-2.json", "part-3.json"]);
    const p1 = JSON.parse(fs.readFileSync(L.plan(1), "utf8"));
    expect(p1.part).toBe(1);
    expect(p1.cues[0]).toMatchObject({ kind: "say", role: "narrator", spoken: "Part one." });
    expect(logs.join("\n")).toMatch(/Part 1: \d+ cues/);
    expect(logs.join("\n")).toMatch(/no check\.md/);
    // the Part's own "You will hear" line is in the plan
    expect(p1.cues.some((c: { spoken?: string }) => c.spoken === "You will hear two people talking.")).toBe(true);
  });

  it("keeps a plain-text transcript next to script.json, made from the (possibly corrected) script", () => {
    planCommand(L, tools(), {});
    const text = fs.readFileSync(L.transcript, "utf8");
    expect(text).toContain("Listening transcript · demo · Test 1");
    expect(text).toContain("Question 1\n  Woman (f): Where is the library?\n  Man (m): Next to the bank.");
  });

  it("does nothing under --dry-run, and for one Part with --part", () => {
    planCommand(L, tools(), { dryRun: true });
    expect(fs.existsSync(L.planDir)).toBe(false);
    expect(fs.existsSync(L.transcript)).toBe(false);
    planCommand(L, tools(), { part: 2 });
    expect(fs.readdirSync(L.planDir)).toEqual(["part-2.json"]);
  });

  it("stops with a message when three men would have to speak", () => {
    write(L.script, { ...scriptJson, parts: [{ number: 1, structure: "continuous", blocks: [{ question: null, turns: ["A", "B", "C"].map((speaker) => ({ speaker, gender: "m", text: "Hello." })) }] }] });
    expect(planCommand(L, tools(), {}).ok).toBe(false);
    expect(logs.join("\n")).toMatch(/more than two men/);
  });

  it("says when the transcript is missing", () => {
    fs.rmSync(L.script);
    expect(() => planCommand(L, tools(), {})).toThrow(/pnpm listening extract first/);
  });
});

describe("the chain: plan → synth → build → qa", () => {
  it("makes a file for every Part and a manifest, and does no work twice", async () => {
    const t = tools();
    planCommand(L, t, {});
    expect((await synthCommand(L, t, { dryRun: true })).ok).toBe(true);
    expect(t.speech().calls).toHaveLength(0);

    expect((await synthCommand(L, t, {})).ok).toBe(true);
    const made = t.speech().calls.length;
    expect(made).toBeGreaterThan(5);
    expect(fs.readdirSync(L.cacheDir)).toHaveLength(made);
    expect((await synthCommand(L, t, {})).ok).toBe(true);
    expect(t.speech().calls).toHaveLength(made); // everything was cached

    expect((await buildCommand(L, t, {})).ok).toBe(true);
    const manifest = JSON.parse(fs.readFileSync(L.manifest, "utf8"));
    expect(manifest.parts.map((p: { part: number }) => p.part)).toEqual([1, 2, 3]);
    expect(manifest).toMatchObject({ slug: "demo", models: { primary: "tts", secondary: null }, version: 1 });
    for (const p of manifest.parts) {
      const file = fs.readFileSync(path.join(L.dir, p.file));
      expect(file.length).toBe(p.bytes);
      expect(samplesOf(file).length / 24000).toBeCloseTo(p.seconds, 1);
    }
  });

  it("builds one Part and keeps the others in the manifest; rebuilding with other voices drops the old entries", async () => {
    const t = tools();
    planCommand(L, t, {});
    await synthCommand(L, t, {});
    await buildCommand(L, t, {});
    const before = JSON.parse(fs.readFileSync(L.manifest, "utf8"));
    await buildCommand(L, t, { part: 2 });
    const after = JSON.parse(fs.readFileSync(L.manifest, "utf8"));
    expect(after.parts.map((p: { part: number }) => p.part)).toEqual([1, 2, 3]);
    expect(after.parts[0].sha256).toBe(before.parts[0].sha256);

    const other = tools({ voices: () => VoicesConfig.parse({ ...voices, roles: { ...voices.roles, narrator: { voice: "Other" } } }) });
    await synthCommand(L, other, { part: 2 });
    await buildCommand(L, other, { part: 2 });
    expect(JSON.parse(fs.readFileSync(L.manifest, "utf8")).parts.map((p: { part: number }) => p.part)).toEqual([2]);
    expect(logs.join("\n")).toMatch(/voices or models differ/);
  });

  it("build replaces an audio.json from an older format instead of stopping on it", async () => {
    const t = tools();
    planCommand(L, t, {});
    await synthCommand(L, t, {});
    write(L.manifest, { version: 1, slug: "demo", parts: [{ part: 1, spans: [{ tag: "x", role: null, start: 0, end: 1 }] }] });
    expect((await buildCommand(L, t, {})).ok).toBe(true);
    expect(logs.join("\n")).toMatch(/audio\.json is not usable/);
    expect(JSON.parse(fs.readFileSync(L.manifest, "utf8")).parts).toHaveLength(3);
  });

  it("build says which recordings are missing, and exits non-zero", async () => {
    const t = tools();
    planCommand(L, t, {});
    const r = await buildCommand(L, t, {});
    expect(r.ok).toBe(false);
    expect(logs.join("\n")).toMatch(/not made yet \(run synth\)/);
  });

  it("synth exits non-zero, naming the cue, when a recording cannot be made", async () => {
    const t = tools({ speech: () => fakeSpeech({ failures: 99 }) });
    planCommand(L, t, {});
    const r = await synthCommand(L, t, {});
    expect(r.ok).toBe(false);
    expect(logs.join("\n")).toMatch(/✗ Part \d .* server said no/);
  });

  it("qa passes when every cue is heard as said, and writes qa.md with the times", async () => {
    const t = tools();
    planCommand(L, t, {});
    await synthCommand(L, t, {});
    await buildCommand(L, t, {});
    const withAsr = tools({ speech: t.speech, transcriber: () => perfectAsr(t) });
    const r = await qaCommand(L, withAsr, {});
    const report = fs.readFileSync(L.qa, "utf8");
    expect(r.ok).toBe(true);
    expect(report).toMatch(/✓ no red/);
    expect(report).toMatch(/The test allows 30 min/);
    expect(report).toMatch(/Part 1: Q1 /);
  });

  it("qa fails, and says where, when a cue is heard wrong", async () => {
    const t = tools();
    planCommand(L, t, {});
    await synthCommand(L, t, {});
    await buildCommand(L, t, {});
    const r = await qaCommand(L, tools({ speech: t.speech, transcriber: () => fakeTranscriber(() => "completely different words here") }), {});
    expect(r.ok).toBe(false);
    expect(fs.readFileSync(L.qa, "utf8")).toMatch(/Cues to look at[\s\S]*✗/);
  });

  it("qa without the recognizer still checks the files", async () => {
    const t = tools();
    planCommand(L, t, {});
    await synthCommand(L, t, {});
    await buildCommand(L, t, {});
    const r = await qaCommand(L, tools({ speech: t.speech, transcriber: () => { throw new Error("must not be asked"); } }), { noAsr: true });
    expect(r.ok).toBe(true);
    // a file that was changed after the build is caught
    fs.appendFileSync(L.audio(1), Buffer.from([1, 2, 3, 4]));
    expect((await qaCommand(L, t, { noAsr: true })).ok).toBe(false);
  });

  it("qa refuses before there is anything built", async () => {
    expect((await qaCommand(L, tools(), {})).ok).toBe(false);
    expect(logs.join("\n")).toMatch(/run build first/);
  });

  it("all runs the four stages and stops at the first that fails", async () => {
    const t = tools({ transcriber: () => fakeTranscriber(() => "") });
    // the recognizer hears nothing: plan, synth and build go through, qa is where it fails
    const r = await allCommand(L, t, {});
    expect(logs.filter((l) => l.startsWith("==")).map((l) => l.slice(3))).toEqual(["plan", "synth", "build", "qa"]);
    expect(r.ok).toBe(false);

    logs.length = 0;
    const broken = tools({ speech: () => fakeSpeech({ failures: 99 }) });
    fs.rmSync(L.cacheDir, { recursive: true, force: true });
    expect((await allCommand(L, broken, {})).ok).toBe(false);
    expect(logs.filter((l) => l.startsWith("==")).map((l) => l.slice(3))).toEqual(["plan", "synth"]);
  });
});

describe("subtitles", () => {
  it("build writes timed WebVTT and SRT for every Part, with what is said and by whom", async () => {
    const t = tools();
    planCommand(L, t, {});
    await synthCommand(L, t, {});
    await buildCommand(L, t, {});
    const manifest = JSON.parse(fs.readFileSync(L.manifest, "utf8"));
    for (const p of manifest.parts) {
      const vtt = fs.readFileSync(L.vtt(p.part), "utf8");
      const srt = fs.readFileSync(L.srt(p.part), "utf8");
      const said = p.spans.filter((s: { role: string | null }) => s.role !== null).length;
      expect(vtt.startsWith("WEBVTT")).toBe(true);
      expect(vtt.match(/ --> /g)).toHaveLength(said);
      expect(srt.match(/ --> /g)).toHaveLength(said);
    }
    expect(fs.readFileSync(L.vtt(1), "utf8")).toMatch(/<v Narrator>Part 1\./);
    expect(fs.readFileSync(L.vtt(1), "utf8")).toMatch(/<v Woman>Where is the library\?/);
    expect(fs.readFileSync(L.srt(1), "utf8")).toMatch(/\nMan: Next to the bank\./);
  });
});

describe("archive", () => {
  const built = async () => {
    const t = tools();
    planCommand(L, t, {});
    await synthCommand(L, t, {});
    await buildCommand(L, t, {});
    await qaCommand(L, t, { noAsr: true });
    return t;
  };
  const stored = (rel = ""): string[] => {
    const dir = path.join(root, "store", "archive");
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.relative(path.join(root, "store"), path.join(e.parentPath, e.name))).filter((p) => p.includes(rel)).sort();
  };

  it("needs a finished build", async () => {
    expect((await archiveCommand(L, tools(), {})).ok).toBe(false);
    expect(logs.join("\n")).toMatch(/run build first/);
  });

  it("is a dry run until --apply: says what it would write, writes nothing", async () => {
    const t = await built();
    logs.length = 0;
    expect((await archiveCommand(L, t, {})).ok).toBe(true);
    expect(stored()).toEqual([]);
    expect(fs.existsSync(L.archiveReceipt)).toBe(false);
    const out = logs.join("\n");
    expect(out).toMatch(/DRY RUN/);
    expect(out).toMatch(/archive\/listening\/demo\/\d{4}-\d{2}-\d{2}-[0-9a-f]{8}\//);
    expect(out).toMatch(/store: test store/);
    expect(out).toMatch(/\d+ new, 0 report\(s\) updated, 0 already there/);
  });

  it("stores audio, subtitles, transcript and records under archive/listening/<slug>/<id>/, with a receipt", async () => {
    const t = await built();
    expect((await archiveCommand(L, t, { apply: true })).ok).toBe(true);
    const receipt = JSON.parse(fs.readFileSync(L.archiveReceipt, "utf8"));
    expect(receipt.prefix).toMatch(/^archive\/listening\/demo\/\d{4}-\d{2}-\d{2}-[0-9a-f]{8}$/);
    const rels = stored().map((p) => p.slice(`${receipt.prefix}/`.length));
    expect(rels).toEqual(["audio.json", "audio/part-1.mp3", "audio/part-2.mp3", "audio/part-3.mp3", "qa.md", "script.json", "subtitles/part-1.srt", "subtitles/part-1.vtt", "subtitles/part-2.srt", "subtitles/part-2.vtt", "subtitles/part-3.srt", "subtitles/part-3.vtt", "transcript.txt", "voices.json"].sort());
    const copy = (rel: string) => fs.readFileSync(path.join(root, "store", receipt.prefix, rel));
    expect(copy("audio/part-2.mp3").equals(fs.readFileSync(L.audio(2)))).toBe(true);
    expect(copy("script.json").equals(fs.readFileSync(L.script))).toBe(true);
    expect(copy("subtitles/part-1.vtt").toString()).toBe(fs.readFileSync(L.vtt(1), "utf8"));
    expect(JSON.parse(copy("voices.json").toString()).roles.narrator.voice).toBe("N");
  });

  it("archives the same set only once: a second run changes nothing, a changed report is updated, a changed set is a new folder", async () => {
    const t = await built();
    await archiveCommand(L, t, { apply: true });
    const first = stored();
    logs.length = 0;
    await archiveCommand(L, t, { apply: true });
    expect(stored()).toEqual(first);
    expect(logs.join("\n")).toMatch(/0 new, 0 report\(s\) updated, \d+ already there/);

    fs.appendFileSync(L.qa, "\nlistened to it: fine\n");
    logs.length = 0;
    await archiveCommand(L, t, { apply: true });
    expect(stored()).toEqual(first);
    expect(logs.join("\n")).toMatch(/0 new, 1 report\(s\) updated/);

    // other words, other audio: a new folder next to the old one, the old one untouched
    write(L.script, { ...scriptJson, parts: scriptJson.parts.map((p) => (p.number === 3 ? { ...p, blocks: [{ question: null, turns: turns("Shall we meet at the museum?", "Yes, the museum.") }] } : p)) });
    planCommand(L, t, {});
    await synthCommand(L, t, {});
    await buildCommand(L, t, {});
    await archiveCommand(L, t, { apply: true });
    const folders = new Set(stored().map((p) => p.split("/").slice(0, 4).join("/")));
    expect(folders.size).toBe(2);
  });

  it("refuses audio that is not the one audio.json describes, and writes nothing", async () => {
    const t = await built();
    fs.appendFileSync(L.audio(2), Buffer.from([0, 0, 0]));
    expect((await archiveCommand(L, t, { apply: true })).ok).toBe(false);
    expect(logs.join("\n")).toMatch(/Part 2: the audio file is not the one audio\.json describes/);
    expect(stored()).toEqual([]);
  });

  it("refuses to overwrite something already stored with other content", async () => {
    const t = await built();
    await archiveCommand(L, t, { apply: true });
    const file = stored().find((p) => p.endsWith("transcript.txt"))!;
    fs.writeFileSync(path.join(root, "store", file), "tampered");
    logs.length = 0;
    expect((await archiveCommand(L, t, { apply: true })).ok).toBe(false);
    expect(logs.join("\n")).toMatch(/already exist with other content \(transcript\.txt\)/);
    expect(fs.readFileSync(path.join(root, "store", file), "utf8")).toBe("tampered");
  });

  it("says when the set is incomplete or its reports are missing or old", async () => {
    const t = await built();
    fs.rmSync(L.qa);
    await archiveCommand(L, t, {});
    expect(logs.join("\n")).toMatch(/no qa\.md: run qa before archiving/);
    logs.length = 0;
    await buildCommand(L, t, { part: 1 }); // leaves 2 and 3 in the manifest
    const manifest = JSON.parse(fs.readFileSync(L.manifest, "utf8"));
    manifest.parts = manifest.parts.filter((p: { part: number }) => p.part !== 3);
    fs.writeFileSync(L.manifest, JSON.stringify(manifest));
    await archiveCommand(L, t, {});
    expect(logs.join("\n")).toMatch(/Part 3 of the transcript has no audio yet/);
  });
});

describe("check", () => {
  const llm = (answers: Record<number, string | null>): LlmClient => ({
    description: "fake llm",
    model: "fake",
    async parse() {
      return { answers: Object.entries(answers).map(([number, choice]) => ({ number: Number(number), choice })) } as never;
    },
  });

  it("passes when the model reaches the key's answers, and says what it cannot check", async () => {
    const r = await checkCommand(L, tools({ llm: () => llm({ 3: "B" }) }), {});
    expect(r.ok).toBe(true);
    const report = fs.readFileSync(L.check, "utf8");
    expect(report).toMatch(/No disagreement/);
    expect(report).toMatch(/picture question/);
  });

  it("fails when the model reaches another answer than the key", async () => {
    const r = await checkCommand(L, tools({ llm: () => llm({ 3: "C" }) }), {});
    expect(r.ok).toBe(false);
    expect(fs.readFileSync(L.check, "utf8")).toMatch(/the model answers C, the key says B/);
  });

  it("fails when a gap answer is not in the transcript", async () => {
    write(L.script, { ...scriptJson, parts: scriptJson.parts.map((p) => (p.number === 2 ? { ...p, blocks: [{ question: null, turns: turns("The tour starts at five.") }] } : p)) });
    const r = await checkCommand(L, tools({ llm: () => llm({ 3: "B" }) }), {});
    expect(r.ok).toBe(false);
  });

  it("--no-model needs no model at all", async () => {
    expect((await checkCommand(L, tools(), { noModel: true })).ok).toBe(true);
  });
});

describe("extract", () => {
  /** A model that "reads" Part N of the invented transcript, whichever Part it is asked for. */
  const reader = (parts = scriptJson.parts): LlmClient => ({
    description: "fake llm",
    model: "fake",
    async parse(_schema, _system, content) {
      const asked = content.map((c) => (c.type === "text" ? /Part (\d+)/.exec(c.text)?.[1] : undefined)).find(Boolean);
      return { testNumber: 1, part: parts.find((p) => p.number === Number(asked)) } as never;
    },
  });
  const withPdf = () => write(L.keyPdf, "not read: the renderer is a fake");

  it("will not overwrite a transcript that may have been corrected by hand", async () => {
    const r = await extractCommand(L, tools(), {});
    expect(r.ok).toBe(false);
    expect(logs.join("\n")).toMatch(/pass --force/);
  });

  it("needs the key.pdf", async () => {
    const r = await extractCommand(L, tools(), { force: true });
    expect(r.ok).toBe(false);
    expect(logs.join("\n")).toMatch(/key\.pdf not found/);
  });

  it("reads each listening Part of the test and saves the transcript", async () => {
    withPdf();
    fs.rmSync(L.script);
    const r = await extractCommand(L, tools({ llm: () => reader() }), {});
    expect(r.ok).toBe(true);
    const saved = JSON.parse(fs.readFileSync(L.script, "utf8"));
    expect(saved.parts.map((p: { number: number }) => p.number)).toEqual([1, 2, 3]);
    expect(saved.testNumber).toBe(1);
    expect(logs.join("\n")).toMatch(/Read it against the scan/);
  });

  it("with --part replaces that Part and keeps the rest", async () => {
    withPdf();
    const edited = { ...scriptJson, parts: scriptJson.parts.map((p) => (p.number === 3 ? { ...p, blocks: [{ question: null, turns: turns("Hand-corrected words.") }] } : p)) };
    write(L.script, edited);
    const redone = scriptJson.parts.map((p) => (p.number === 2 ? { ...p, blocks: [{ question: null, turns: turns("The tour starts at 4.20, again.") }] } : p));
    expect((await extractCommand(L, tools({ llm: () => reader(redone) }), { part: 2, force: true })).ok).toBe(true);
    const saved = JSON.parse(fs.readFileSync(L.script, "utf8"));
    expect(saved.parts.map((p: { number: number }) => p.number)).toEqual([1, 2, 3]);
    expect(saved.parts[1].blocks[0].turns[0].text).toBe("The tour starts at 4.20, again.");
    expect(saved.parts[2].blocks[0].turns[0].text).toBe("Hand-corrected words."); // not read again
  });

  it("saves a transcript that does not fit the test, so it can be fixed by hand, but fails", async () => {
    withPdf();
    fs.rmSync(L.script);
    const unclear = scriptJson.parts.map((p) => (p.number === 1 ? { ...p, blocks: [{ question: 1, turns: turns("Where is the [unclear] library?", "Here.") }] } : p));
    const r = await extractCommand(L, tools({ llm: () => reader(unclear) }), {});
    expect(r.ok).toBe(false);
    expect(fs.existsSync(L.script)).toBe(true);
    expect(logs.join("\n")).toMatch(/\[unclear\]/);
  });

  it("names the Part that failed", async () => {
    withPdf();
    fs.rmSync(L.script);
    const broken: LlmClient = { description: "x", model: "x", async parse() { throw new Error("model fell over"); } };
    await expect(extractCommand(L, tools({ llm: () => broken }), {})).rejects.toThrow(/Part 1: model fell over/);
  });
});

describe("audition", () => {
  it("makes one file per role and one per voice, and an index", async () => {
    const out = path.join(root, "audition");
    const t = tools({ voices: () => VoicesConfig.parse({ ...voices, candidates: ["Extra One"] }) });
    expect((await auditionCommand(out, t)).ok).toBe(true);
    const files = fs.readdirSync(out).sort();
    expect(files).toEqual(expect.arrayContaining(["index.md", "role-narrator.mp3", "role-f1.mp3", "role-f2.mp3", "role-m1.mp3", "role-m2.mp3", "voice-Extra_One.mp3", "voice-N.mp3"]));
    expect(fs.readFileSync(path.join(out, "index.md"), "utf8")).toContain("Extra One");
    // the numbers line is normalized before it is spoken
    const said = t.speech().calls.map((c) => c.text).join("\n");
    expect(said).toMatch(/H, A, W, K, I, N, S/);
    expect(said).not.toMatch(/0795/);
  });
});
