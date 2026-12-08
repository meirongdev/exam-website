import { cardinal, digitByDigit, ordinal, year } from "./numbers";

/**
 * Written text → what a speaker says, for the text-to-speech model and for comparing what the
 * model said with what it was given. Speech models read numbers, times, dates, spelled names and
 * abbreviations unevenly, and a listening test is full of them (a phone number, a spelled surname, a
 * time, a price), so they are spelled out in words here, the same way every time.
 *
 * Pure and deterministic. Anything no rule covers is left as it is; the round-trip check in the
 * quality step (qa.ts) is what finds what slipped through. Bump NORMALIZE_VERSION when a rule changes
 * what comes out: recordings are cached by the text sent to the model, and audio.json records the version.
 */
export const NORMALIZE_VERSION = 2; // 2: a doubled letter in a spelling is said twice; web addresses are said out

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const MONTH = `(?:${MONTHS.join("|")})`;

function money(whole: string, minor: string | undefined, major: [string, string], small: [string, string]): string {
  const w = Number(whole);
  const m = minor === undefined ? null : Number(minor);
  const unit = (n: number, names: [string, string]) => `${cardinal(n)} ${n === 1 ? names[0] : names[1]}`;
  if (w === 0 && m !== null) return unit(m, small);
  return m ? `${unit(w, major)} ${cardinal(m)}` : unit(w, major);
}

function clock(hour: number, minute: number, meridiem: string | null): string {
  const suffix = meridiem ? ` ${meridiem.toLowerCase()} m` : "";
  if (minute === 0) return meridiem ? `${cardinal(hour)}${suffix}` : `${cardinal(hour)} o'clock`;
  return `${cardinal(hour)} ${minute < 10 ? `oh ${cardinal(minute)}` : cardinal(minute)}${suffix}`;
}

export function normalizeForSpeech(input: string): string {
  let s = input;

  // Typography.
  s = s
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/…/g, "...")
    .replace(/\s*[–—]\s*/g, ", ")
    .replace(/ /g, " ");

  // Stage directions: `[pause]`, `[laughs]`, and the few parenthesised sounds a transcript prints.
  s = s.replace(/\[[^\]]*\]/g, " ").replace(/\((?:laughs?|laughing|pause|coughs?|sighs?|sneezes?|clears throat|beep|music)\)/gi, " ");

  // Spelled letters: H-A-W-K-I-N-S and H A W K I N S (three or more) are read letter by letter.
  // "A-double R" is the one place the speech model and the recognizer both stumble ("double-u R"), so
  // the letter is simply said twice.
  s = s.replace(/-double ([A-Z])\b/g, "-$1-$1");
  s = s.replace(/\b(?:[A-Z]-)+[A-Z]\b/g, (m) => m.split("-").join(", "));
  s = s.replace(/\b[A-Z](?: [A-Z]){2,}\b/g, (m) => m.split(" ").join(", "));

  // Web addresses are said out: "w w w dot sunnyfarm dot com".
  s = s.replace(/\bwww\.([A-Za-z0-9-]+)\.([A-Za-z]{2,}(?:\.[A-Za-z]{2,})?)\b/g, (_, name, tld) => `w w w dot ${name} dot ${String(tld).replace(/\./g, " dot ")}`);

  // Money.
  s = s.replace(/£(\d+)(?:\.(\d{2}))?/g, (_, w, m) => money(w, m, ["pound", "pounds"], ["penny", "pence"]));
  s = s.replace(/\$(\d+)(?:\.(\d{2}))?/g, (_, w, m) => money(w, m, ["dollar", "dollars"], ["cent", "cents"]));
  s = s.replace(/€(\d+)(?:\.(\d{2}))?/g, (_, w, m) => money(w, m, ["euro", "euros"], ["cent", "cents"]));
  s = s.replace(/\b(\d+)p\b/g, (_, n) => `${cardinal(Number(n))} ${Number(n) === 1 ? "penny" : "pence"}`);

  // Clock times: 10.15, 4:30, 4.20 pm, 9 am.
  s = s.replace(/(?<![\d.:])(\d{1,2})[.:](\d{2})\s*([ap])(?:\.m|m)\b/gi, (_, h, m, ap) => clock(Number(h), Number(m), ap));
  s = s.replace(/(?<![\d.:])(\d{1,2})\s*([ap])(?:\.m|m)\b/gi, (_, h, ap) => clock(Number(h), 0, ap));
  s = s.replace(/(?<![\d.:])([01]?\d|2[0-3])[.:]([0-5]\d)(?![\d:])/g, (_, h, m) => clock(Number(h), Number(m), null));

  // Dates: 22nd March / 22 March → "the twenty-second of March"; March 22nd → "March the twenty-second".
  s = s.replace(new RegExp(`(?:\\b[Tt]he\\s+)?\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?(${MONTH})\\b`, "g"), (all, d, month) => (Number(d) >= 1 && Number(d) <= 31 ? `the ${ordinal(Number(d))} of ${month}` : all));
  s = s.replace(new RegExp(`\\b(${MONTH})\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?![.:]?\\d)`, "g"), (all, month, d) => (Number(d) >= 1 && Number(d) <= 31 ? `${month} the ${ordinal(Number(d))}` : all));

  // Years, where the words around them make clear it is one.
  s = s.replace(new RegExp(`\\b(in|since|from|until|till|by|before|after|born|year|${MONTH})\\s+(1\\d{3}|20\\d{2})\\b`, "g"), (_, lead, n) => `${lead} ${year(Number(n))}`);

  // Ordinals and percentages.
  s = s.replace(/\b(\d+)(?:st|nd|rd|th)\b/g, (_, n) => ordinal(Number(n)));
  s = s.replace(/(\d+(?:\.\d+)?)\s*%/g, (_, n) => `${n} percent`);

  // Phone numbers and other long digit strings, read digit by digit; each group of a phone number
  // becomes its own phrase, so the pause the speaker makes between groups is kept.
  s = s.replace(/(?<!\d)(?<!\d\.)\d{2,5}(?:[ -]\d{2,5}){1,4}(?!\d|\.\d)/g, (m) => {
    const groups = m.split(/[ -]/);
    return groups.join("").length >= 7 ? groups.map(digitByDigit).join(", ") : m;
  });
  s = s.replace(/(?<!\d)(?<!\d\.)\d{6,}(?!\d|\.\d)/g, (m) => digitByDigit(m));

  // Plain numbers.
  s = s.replace(/\b\d{1,3}(?:,\d{3})+\b/g, (m) => m.replace(/,/g, ""));
  s = s.replace(/(?<!\d)(?<!\d\.)(\d+)\.(\d+)(?!\d|\.\d)/g, (_, whole, frac) => `${cardinal(Number(whole))} point ${[...frac].map((d) => cardinal(Number(d))).join(" ")}`);
  s = s.replace(/\b\d+\b/g, (m) => (Number(m) <= 999_999_999 ? cardinal(Number(m)) : digitByDigit(m)));

  // Abbreviations a speaker says in full.
  s = s
    .replace(/\bMr\.?(?=\s|$)/g, "Mister")
    .replace(/\bMrs\.?(?=\s|$)/g, "Missus")
    .replace(/\bMs\.?(?=\s|$)/g, "Miss")
    .replace(/\bDr\.?(?=\s|$)/g, "Doctor")
    .replace(/\bO\.?K\.?\b/g, "okay");

  return s
    .replace(/\s+([,.;:!?])/g, "$1")
    .replace(/,(?:\s*,)+/g, ",")
    .replace(/\s+/g, " ")
    .trim();
}
