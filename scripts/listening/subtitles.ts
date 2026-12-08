import type { ListeningScript } from "@/listening/schema";
import type { ManifestPart } from "./manifest";

/**
 * The readable forms of a listening transcript: `transcript.txt` (the whole transcript, from
 * script.json) and one timed subtitle file per Part (WebVTT and SRT, from the finished audio's
 * timeline). They are for people: checking the audio against the words, and the archive. The audio is made from
 * script.json, never from these. Pure functions: text in, text out.
 */

const LABEL: Record<string, string> = { narrator: "Narrator", f1: "Woman", f2: "Woman 2", m1: "Man", m2: "Man 2" };
export const roleLabel = (role: string): string => LABEL[role] ?? role;

export type SubtitleCue = { start: number; end: number; role: string; text: string };

/** What is said, and when, in a Part's file. A pause is not a cue. */
export function subtitleCues(entry: ManifestPart): SubtitleCue[] {
  const cues: SubtitleCue[] = [];
  for (const s of entry.spans) {
    if (s.role === null) continue;
    if (!s.text) throw new Error(`Part ${entry.part}: the span "${s.tag}" has no text; run build again`);
    cues.push({ start: s.start, end: s.end, role: s.role, text: s.text.replace(/\s+/g, " ").trim() });
  }
  return cues;
}

/** HH:MM:SS.mmm (`,` before the milliseconds for SRT). Rounds to the millisecond once, so 59.9996 s is 00:01:00.000. */
export function timestamp(seconds: number, separator: "." | ","): string {
  const ms = Math.max(0, Math.round(seconds * 1000));
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  const s = Math.floor((ms % 60_000) / 1000);
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${p(h)}:${p(m)}:${p(s)}${separator}${p(ms % 1000, 3)}`;
}

const vttEscape = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function renderVtt(entry: ManifestPart): string {
  const body = subtitleCues(entry).map((c, i) => `${i + 1}\n${timestamp(c.start, ".")} --> ${timestamp(c.end, ".")}\n<v ${roleLabel(c.role)}>${vttEscape(c.text)}`);
  return `WEBVTT\n\n${body.join("\n\n")}\n`;
}

export function renderSrt(entry: ManifestPart): string {
  const body = subtitleCues(entry).map((c, i) => `${i + 1}\n${timestamp(c.start, ",")} --> ${timestamp(c.end, ",")}\n${roleLabel(c.role)}: ${c.text}`);
  return `${body.join("\n\n")}\n`;
}

/** The whole transcript as plain text, for reading against the scan. */
export function renderTranscript(slug: string, script: ListeningScript): string {
  const lines = [`Listening transcript · ${slug}${script.testNumber ? ` · Test ${script.testNumber}` : ""}`, ""];
  for (const part of [...script.parts].sort((a, b) => a.number - b.number)) {
    lines.push(`Part ${part.number} (${part.structure === "per-question" ? "one recording per question" : "one recording, played twice"})`, "");
    for (const [i, block] of part.blocks.entries()) {
      lines.push(block.example ? "Example" : block.question !== null ? `Question ${block.question}` : part.blocks.length > 1 ? `Section ${i + 1}` : "Recording");
      for (const t of block.turns) lines.push(`  ${t.speaker} (${t.gender}): ${t.text.replace(/\s+/g, " ").trim()}`);
      lines.push("");
    }
  }
  return `${lines.join("\n").trimEnd()}\n`;
}
