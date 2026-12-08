import { z } from "zod";
import { expandOptionalText, type KeySheet } from "@/ingest/key";
import type { LlmClient } from "@/llm/client";
import type { Item, Part, TestDocument } from "@/schema/content";
import { comparableWords } from "./qa";
import { normalizeForSpeech } from "./normalize";
import { partText, type ListeningScript, type ScriptPart } from "./schema";

/**
 * Checks of a transcript against the test it belongs to, before any audio is made. A transcript that
 * disagrees with the answer key would give recordings that teach the wrong answer, which is worse than no
 * recording, so this is the cheapest place to catch a misread page: the gap answers must be said, and
 * (for the multiple-choice and matching Parts) a model that sees only the transcript must reach the key's answers.
 * Picture questions (Part 1) cannot be checked from words and are listed for a person to listen to.
 */

export type Problem = { severity: "error" | "warning" | "note"; part?: number; question?: number; message: string };

const listeningOf = (doc: TestDocument) => doc.papers.find((p) => p.kind === "listening");

const MONTHS = new Set(["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"]);

/** An answer with a month in it ("3rd May") is also there when the day and the month are said close together ("the 3rd to the 9th of May"). */
function containsDateNear(hay: string[], needle: string[]): boolean {
  const month = needle.find((w) => MONTHS.has(w));
  if (!month) return false;
  const day = needle.filter((w) => w !== month);
  if (day.length === 0 || day.length > hay.length) return false;
  for (let i = 0; i + day.length <= hay.length; i++) {
    if (!day.every((w, j) => hay[i + j] === w)) continue;
    const from = Math.max(0, i - 8);
    if (hay.slice(from, i + day.length + 8).includes(month)) return true;
  }
  return false;
}

function containsSequence(hay: string[], needle: string[]): boolean {
  if (needle.length === 0 || needle.length > hay.length) return false;
  outer: for (let i = 0; i + needle.length <= hay.length; i++) {
    for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer;
    return true;
  }
  return false;
}

const CURRENCY_WORDS = new Set(["pound", "pounds", "pence", "penny", "euro", "euros", "dollar", "dollars", "cent", "cents"]);
const HOURS = ["twelve", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven"]; // index = hour % 12
const MINUTES_PAST: Record<string, string[]> = {
  half: ["thirty"],
  quarter: ["fifteen"],
  five: ["oh", "five"],
  ten: ["ten"],
  twenty: ["twenty"],
  "twenty five": ["twenty", "five"],
};
const MINUTES_TO: Record<string, [string, string[]]> = {
  // "quarter to eight" = "seven forty-five": the hour before, and the minutes as they are written
  quarter: ["", ["forty", "five"]],
  five: ["", ["fifty", "five"]],
  ten: ["", ["fifty"]],
  twenty: ["", ["forty"]],
  "twenty five": ["", ["thirty", "five"]],
};
const DIGIT_WORDS = new Set(["oh", "zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"]);

/**
 * A looser reading of a text, only for finding an answer in a transcript: one token per word with no
 * spelling runs joined (so "a U-turn" stays "a", "u", "turn"), "zero" as "oh", "double seven" as two
 * sevens, and currency words dropped ("six pounds thirty" = "6.30"). The strict `comparableWords` is tried first.
 */
function looseWords(text: string): string[] {
  const raw = normalizeForSpeech(text)
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9\s-]/g, " ")
    .replace(/-/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .map((t) => (t === "zero" ? "oh" : t));
  const out: string[] = [];
  for (let i = 0; i < raw.length; i++) {
    const t = raw[i];
    if (CURRENCY_WORDS.has(t)) continue;
    const time = spokenTime(raw, i);
    if (time) {
      out.push(...time.words);
      i += time.length - 1;
      continue;
    }
    if (t === "double" && DIGIT_WORDS.has(raw[i + 1] ?? "")) {
      out.push(raw[i + 1], raw[i + 1]);
      i++;
      continue;
    }
    out.push(t);
  }
  return out;
}

/** "half past seven" / "quarter to eight" at raw[i]: the same time as it is written in digits ("seven thirty", "seven forty five"). */
function spokenTime(raw: string[], i: number): { words: string[]; length: number } | null {
  const minutes = raw[i] === "twenty" && raw[i + 1] === "five" ? "twenty five" : raw[i];
  const used = minutes === "twenty five" ? 2 : 1;
  const link = raw[i + used];
  const hour = HOURS.indexOf(raw[i + used + 1] ?? "");
  if (hour < 0) return null;
  if (link === "past" && MINUTES_PAST[minutes]) return { words: [HOURS[hour], ...MINUTES_PAST[minutes]], length: used + 2 };
  if (link === "to" && MINUTES_TO[minutes]) return { words: [HOURS[(hour + 11) % 12], ...MINUTES_TO[minutes][1]], length: used + 2 };
  return null;
}

/** A word of the transcript that is the start of a single-word answer, or the answer the start of it ("photo" / "photograph"). */
function shorterFormOf(answers: string[][], hay: string[]): string | null {
  for (const v of answers) {
    if (v.length !== 1 || v[0].length < 4) continue;
    const found = hay.find((w) => w.length >= 4 && w !== v[0] && (v[0].startsWith(w) || w.startsWith(v[0])));
    if (found) return found;
  }
  return null;
}

/** Does the transcript have the shape of the test: the same Parts, and a recording for each question where it is split by question? */
export function checkStructure(script: ListeningScript, doc: TestDocument): Problem[] {
  const problems: Problem[] = [];
  const paper = listeningOf(doc);
  if (!paper) return [{ severity: "error", message: "the test has no listening paper" }];

  for (const p of script.parts) {
    for (const [i, b] of p.blocks.entries()) {
      if (b.turns.some((t) => /\[unclear/i.test(t.text))) problems.push({ severity: "error", part: p.number, message: `block ${i + 1}: text the model could not read (marked [unclear]); read it from the scan and fix script.json` });
    }
  }

  const seen = new Set<number>();
  for (const p of script.parts) {
    if (seen.has(p.number)) problems.push({ severity: "error", part: p.number, message: "the transcript has this Part twice" });
    seen.add(p.number);
    if (!paper.parts.some((x) => x.number === p.number)) problems.push({ severity: "warning", part: p.number, message: "the transcript has a Part the test does not have" });
  }

  for (const part of paper.parts) {
    const sp = script.parts.find((p) => p.number === part.number);
    if (!sp) {
      problems.push({ severity: "error", part: part.number, message: "no transcript for this Part" });
      continue;
    }
    if (!sp.blocks.some((b) => !b.example)) problems.push({ severity: "error", part: part.number, message: "only an example, no recording" });
    for (const [i, b] of sp.blocks.entries()) {
      const bySpeaker = new Map<string, Set<string>>();
      for (const t of b.turns) bySpeaker.set(t.speaker.toLowerCase(), (bySpeaker.get(t.speaker.toLowerCase()) ?? new Set()).add(t.gender));
      for (const [name, genders] of bySpeaker) {
        if (genders.size > 1) problems.push({ severity: "warning", part: part.number, message: `block ${i + 1}: "${name}" is both a woman and a man` });
      }
    }
    if (sp.structure === "per-question") {
      const wanted = new Set(part.items.map((i) => i.number));
      const got = sp.blocks.filter((b) => !b.example).map((b) => b.question);
      for (const n of wanted) if (!got.includes(n)) problems.push({ severity: "error", part: part.number, question: n, message: "no recording for this question" });
      for (const q of got) if (q === null || !wanted.has(q)) problems.push({ severity: "error", part: part.number, question: q ?? undefined, message: "a recording for a question the Part does not have" });
    }
  }
  return problems;
}

/** Every typed answer (gap fill) must be said in its Part, in at least one of the ways the key accepts it. */
export function checkGapAnswers(script: ListeningScript, doc: TestDocument, key: KeySheet): Problem[] {
  const problems: Problem[] = [];
  const paper = listeningOf(doc);
  const answers = new Map((key.papers.find((p) => p.kind === "listening")?.answers ?? []).map((a) => [a.number, a.accepted]));
  for (const part of paper?.parts ?? []) {
    const sp = script.parts.find((p) => p.number === part.number);
    if (!sp) continue;
    const hay = comparableWords(partText(sp));
    for (const item of part.items) {
      if (item.prompt.type !== "gap_text") continue;
      const accepted = answers.get(item.number);
      if (!accepted) {
        problems.push({ severity: "warning", part: part.number, question: item.number, message: "no answer in the key to look for" });
        continue;
      }
      // "4.99" with no sign is a price here: it is said "four pounds ninety-nine"
      const texts = accepted.flatMap(expandOptionalText).flatMap((t) => (/^\d+\.\d{2}$/.test(t) ? [t, `£${t}`] : [t]));
      const variants = texts.map(comparableWords);
      if (variants.some((v) => containsSequence(hay, v))) continue;
      const looseHay = looseWords(partText(sp));
      if (texts.map(looseWords).some((v) => containsSequence(looseHay, v) || containsDateNear(looseHay, v))) continue;
      const shorter = shorterFormOf(texts.map(looseWords), looseHay);
      if (shorter) {
        // The recording and the key disagree on the form, not on the word: look at the page, then decide.
        problems.push({ severity: "warning", part: part.number, question: item.number, message: `the key's answer (${accepted.join(" / ")}) is not said as such; the recording says "${shorter}"` });
        continue;
      }
      problems.push({ severity: "error", part: part.number, question: item.number, message: `the key's answer (${accepted.join(" / ")}) is not said in the transcript` });
    }
  }
  return problems;
}

// ---------------------------------------------------------------------------
// Answering from the transcript with a model
// ---------------------------------------------------------------------------

export const ModelAnswers = z.object({
  answers: z.array(z.object({ number: z.number().int(), choice: z.string().nullable() })),
});

/** The transcript of a Part as the model reads it. */
export function renderTranscript(part: ScriptPart): string {
  return part.blocks
    .map((b, i) => {
      const label = b.example ? "Example recording" : part.structure === "per-question" ? `Recording for question ${b.question ?? i + 1}` : `Recording, section ${i + 1}`;
      return `### ${label}\n${b.turns.map((t) => `${t.speaker}: ${t.text}`).join("\n")}`;
    })
    .join("\n\n");
}

export type ModelQuestion = { number: number; text: string; keys: string[] };

/** Choice questions of a Part, as text. Picture questions and typed answers are not included. */
export function modelQuestions(part: Part): ModelQuestion[] {
  const out: ModelQuestion[] = [];
  for (const item of part.items) {
    const p = item.prompt;
    if (p.type === "mcq") out.push({ number: item.number, text: `${item.number}. ${p.stem}\n${p.options.map((o) => `${o.key} ${o.text}`).join("\n")}`, keys: p.options.map((o) => o.key) });
    else if (p.type === "matching" && part.stimulus.kind === "options") {
      const opts = part.stimulus.options;
      out.push({ number: item.number, text: `${item.number}. ${p.stem}\nChoose one of:\n${opts.map((o) => `${o.key} ${o.text}`).join("\n")}`, keys: opts.map((o) => o.key) });
    }
  }
  return out;
}

export async function answerFromTranscript(client: LlmClient, system: string, part: ScriptPart, doc: Part, context: string | null): Promise<Map<number, string | null>> {
  const questions = modelQuestions(doc);
  if (questions.length === 0) return new Map();
  const res = await client.parse(ModelAnswers, system, [
    {
      type: "text",
      text: `${context ? `Context: ${context}\n\n` : ""}Transcript:\n\n${renderTranscript(part)}\n\nQuestions:\n\n${questions.map((q) => q.text).join("\n\n")}`,
    },
  ]);
  const valid = new Map(questions.map((q) => [q.number, q.keys]));
  const out = new Map<number, string | null>();
  for (const a of ModelAnswers.parse(res).answers) {
    const keys = valid.get(a.number);
    if (!keys) continue;
    const choice = a.choice?.trim().toUpperCase() ?? null;
    out.set(a.number, choice && keys.includes(choice) ? choice : null);
  }
  return out;
}

/** Where the model, reading only the transcript, does not reach the key's answer. */
export function compareWithKey(part: number, answers: Map<number, string | null>, key: KeySheet, items: Item[]): Problem[] {
  const keyed = new Map((key.papers.find((p) => p.kind === "listening")?.answers ?? []).map((a) => [a.number, a.accepted]));
  const problems: Problem[] = [];
  for (const [number, choice] of answers) {
    const expected = keyed.get(number)?.[0]?.trim().toUpperCase();
    if (!expected) {
      problems.push({ severity: "warning", part, question: number, message: "no answer in the key to compare with" });
    } else if (choice === null) {
      problems.push({ severity: "warning", part, question: number, message: `the model could not decide from the transcript (key: ${expected}); listen to this one` });
    } else if (choice !== expected) {
      problems.push({ severity: "error", part, question: number, message: `from the transcript the model answers ${choice}, the key says ${expected}` });
    }
  }
  for (const item of items) {
    if (item.prompt.type === "mcq_image") problems.push({ severity: "note", part, question: item.number, message: "picture question: cannot be checked from the words; listen to it against the pictures" });
  }
  return problems;
}
