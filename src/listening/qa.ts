import { normalizeForSpeech } from "./normalize";

/**
 * Quality gates for the synthesized audio. The main one is a round trip: each recorded cue is
 * transcribed by a speech-recognition model and compared with the text it was made from. That finds a
 * truncated or garbled cue, a misread number, a skipped word. It does not find a voice that sounds
 * wrong or a pace that is too fast; a person listens for that. The recognizer is from the same family of
 * models as the speech model, so it may be forgiving: a screen, not a proof. Pure functions.
 */

/**
 * A contraction and its long form are said the same and a recognizer writes either, so both sides are
 * compared long ("why's" = "why is", "isn't" = "is not"). Only the "'s" of words that cannot be possessive;
 * "'d" is left alone (would / had).
 */
function expandContractions(t: string): string {
  return t
    .replace(/\bcannot\b/g, "can not")
    .replace(/\bwon't\b/g, "will not")
    .replace(/\bcan't\b/g, "can not")
    .replace(/\blet's\b/g, "let us")
    .replace(/\b(it|that|what|why|who|where|how|there|here|he|she)'s\b/g, "$1 is")
    .replace(/\b(\w+)n't\b/g, "$1 not")
    .replace(/'m\b/g, " am")
    .replace(/'re\b/g, " are")
    .replace(/'ve\b/g, " have")
    .replace(/'ll\b/g, " will");
}

const BRITISH: Record<string, string> = {
  center: "centre", centers: "centres", favorite: "favourite", favorites: "favourites", color: "colour", colors: "colours",
  colored: "coloured", neighbor: "neighbour", neighbors: "neighbours", theater: "theatre", theaters: "theatres", gray: "grey",
  mom: "mum", moms: "mums", honor: "honour", humor: "humour", flavor: "flavour", behavior: "behaviour", harbor: "harbour",
};

/** American spelling to British, so "center" and "centre" compare equal (the books are British, the recognizer is not). */
function britishSpelling(w: string): string {
  const mapped = BRITISH[w];
  if (mapped) return mapped;
  const ize = /^(\w{3,})iz(e|es|ed|ing)$/.exec(w); // realize / realise
  return ize ? `${ize[1]}is${ize[2]}` : w;
}

/** Words as they are compared: spoken form, lower case, no punctuation, one token per word, letters of a spelling joined. */
export function comparableWords(text: string): string[] {
  const tokens = expandContractions(normalizeForSpeech(text).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/’/g, "'"))
    .replace(/'/g, "")
    .replace(/\balright\b/g, "all right") // two spellings of one word; the recognizer picks either
    .replace(/[^a-z0-9\s-]/g, " ")
    .replace(/-/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .filter((t) => t !== "dot") // a web address is said "dot", a recognizer writes the point
    .map(britishSpelling);
  // "h a w k i n s" (a spelling) and "hawkins" (how a recognizer may write it) must compare equal.
  const out: string[] = [];
  let run = "";
  for (const t of tokens) {
    if (t.length === 1 && /[a-z]/.test(t)) {
      run += t;
      continue;
    }
    if (run) out.push(run);
    run = "";
    out.push(t);
  }
  if (run) out.push(run);
  return out;
}

const NEGATIONS = new Set(["not", "no", "never", "nothing", "nobody", "nowhere", "none"]);
const negations = (words: string[]) => words.filter((w) => NEGATIONS.has(w)).length;

/** Word-level edit distance (substitutions, insertions, deletions count one each). */
export function editDistance(a: string[], b: string[]): number {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = row;
  }
  return prev[b.length];
}

export type Level = "ok" | "check" | "bad";

export type Comparison = { words: number; errors: number; wer: number; level: Level };

/**
 * `ok`: at most 10 % of the words wrong, or at most one wrong word in a very short cue.
 * `bad`: more than 30 % wrong and at least two words. Between: `check`, for a person to listen to.
 */
export function compareSpeech(reference: string, heard: string): Comparison {
  const ref = comparableWords(reference);
  const hyp = comparableWords(heard);
  // The same letters in the same order, cut into words differently ("alright" / "all right"): said the same.
  const errors = ref.join("") === hyp.join("") ? 0 : editDistance(ref, hyp);
  const wer = ref.length === 0 ? (hyp.length === 0 ? 0 : 1) : errors / ref.length;
  let level: Level = "check";
  if (wer <= 0.1 || (ref.length <= 5 && errors <= 1)) level = "ok";
  else if (wer > 0.3 && errors >= 2) level = "bad";
  // A lost or added "not" turns the sentence round, however few words that is: never "ok", always red.
  if (negations(ref) !== negations(hyp)) level = "bad";
  return { words: ref.length, errors, wer, level };
}

export type DurationCheck = "ok" | "too-short" | "too-long";

/**
 * Is a recording as long as its text should make it? Speech models run at roughly 2.5–3.3 words a
 * second; a cue far shorter than that was cut off, one far longer repeats or stalls. Wide limits on
 * purpose: they are for catching a broken response, not for judging pace.
 */
export function checkDuration(spoken: string, seconds: number): DurationCheck {
  const words = spoken.split(/\s+/).filter(Boolean).length;
  if (words === 0) return "ok";
  if (seconds < 0.15 * words) return "too-short";
  if (seconds > 0.9 * words + 2.5) return "too-long";
  return "ok";
}

/** Longest silence in a clip, in seconds (samples below `thresholdDb`). */
export function longestSilence(samples: Int16Array, sampleRate: number, thresholdDb = -50): number {
  const threshold = 32768 * 10 ** (thresholdDb / 20);
  let longest = 0;
  let run = 0;
  for (const s of samples) {
    if (Math.abs(s) < threshold) {
      run++;
      if (run > longest) longest = run;
    } else {
      run = 0;
    }
  }
  return longest / sampleRate;
}
