import type { TextFormat } from "@/schema/content";

/**
 * Normalisation applied to both the student's answer and every accepted
 * answer before comparison. Spelling is never fuzzed (KET requires correct
 * spelling); only formatting noise is removed.
 */

const TRAILING_PUNCT = /[.,;:!?。，；：！？]+$/u;

export function normalizeBase(raw: string): string {
  return raw
    .normalize("NFKC") // full-width → half-width, compatibility forms
    .replace(/[‘’ʼ]/g, "'") // curly apostrophes
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase()
    .replace(TRAILING_PUNCT, "")
    .trim();
}

function normalizeNumber(s: string): string {
  const compact = s.replace(/,/g, "").replace(/\s+/g, "");
  if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(compact)) return String(Number(compact));
  return s;
}

const MERIDIEM = /\s*([ap])\.?\s*m\.?$/;

function normalizeTime(s: string): string {
  const t = s.replace(MERIDIEM, "").trim();
  const m = /^(\d{1,2})(?:\s*[:.]\s*(\d{2}))?$/.exec(t);
  if (!m) return t;
  const hour = String(Number(m[1]));
  return m[2] ? `${hour}:${m[2]}` : hour;
}

function normalizeDate(s: string): string {
  return s
    .replace(/(\d+)(st|nd|rd|th)\b/g, "$1")
    .replace(/\bthe\b|\bof\b/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function normalizeAnswer(raw: string, format: TextFormat): string {
  const base = normalizeBase(raw);
  switch (format) {
    case "number":
      return normalizeNumber(base);
    case "time":
      return normalizeTime(base);
    case "date":
      return normalizeDate(base);
    case "word":
      return base;
  }
}
