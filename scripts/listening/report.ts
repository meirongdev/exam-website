import type { Problem } from "@/listening/check";
import { at, type PartChecks, type ClipQa } from "./stages";
import type { ManifestPart, ManifestSpan } from "./manifest";

/** The markdown reports (check.md, qa.md). Pure: text in, text out. */

const ICON = { error: "✗", warning: "!", note: "·" } as const;

export function renderCheckReport(slug: string, problems: Problem[], info: { parts: number; modelChecked: number[] }): string {
  const errors = problems.filter((p) => p.severity === "error");
  const lines = [`# Listening script check · ${slug}`, "", errors.length ? `**${errors.length} problem(s) to fix before any audio is made.**` : "**No disagreement between the transcript and the key.**", ""];
  lines.push(`Parts in the transcript: ${info.parts}. Parts answered from the transcript by the model: ${info.modelChecked.length ? info.modelChecked.join(", ") : "none"}.`, "");
  for (const severity of ["error", "warning", "note"] as const) {
    const of = problems.filter((p) => p.severity === severity);
    if (!of.length) continue;
    lines.push(`## ${severity === "error" ? "Must fix" : severity === "warning" ? "Look at" : "Cannot be checked automatically"}`, "");
    for (const p of of) lines.push(`- ${ICON[severity]} ${p.part ? `Part ${p.part}` : "Test"}${p.question ? ` q${p.question}` : ""}: ${p.message}`);
    lines.push("");
  }
  return lines.join("\n");
}

export type QuestionTime = { label: string; starts: number[] };

/** When each question (or, for a Part that is one recording, each play) starts, for jumping there while listening. */
export function questionTimes(spans: ManifestSpan[]): QuestionTime[] {
  const first = (tag: RegExp) => {
    const m = new Map<string, number>();
    for (const s of spans) {
      const x = tag.exec(s.tag);
      if (!x) continue;
      const k = x.slice(1).join(":");
      m.set(k, Math.min(m.get(k) ?? Infinity, s.start));
    }
    return m;
  };
  const rows: QuestionTime[] = [];
  const perQuestion = first(/^q(\d+) play (\d) turn 1$/);
  const questions = [...new Set([...perQuestion.keys()].map((k) => Number(k.split(":")[0])))].sort((a, b) => a - b);
  for (const q of questions) rows.push({ label: `Question ${q}`, starts: [1, 2].flatMap((p) => perQuestion.get(`${q}:${p}`) ?? []) });
  const whole = first(/^play (\d) block 1 turn 1$/);
  if (whole.size) rows.push({ label: "Whole recording", starts: [1, 2].flatMap((p) => whole.get(String(p)) ?? []) });
  return rows;
}

const LEVEL_ICON = { ok: "✓", check: "!", bad: "✗" } as const;

export type QaReportInput = {
  slug: string;
  asrModel: string;
  clips: ClipQa[];
  checks: PartChecks[];
  parts: ManifestPart[];
  durationMin: number | null;
  /** Seconds the student needs between Parts to press play on the next one. */
  betweenParts: number;
};

export type QaVerdict = { red: number; yellow: number };

export function qaVerdict(input: Pick<QaReportInput, "clips" | "checks">): QaVerdict {
  const red = input.clips.filter((c) => c.error || c.comparison?.level === "bad").length + input.checks.flatMap((c) => c.problems).filter((p) => p.severity === "error").length;
  const yellow = input.clips.filter((c) => c.comparison?.level === "check").length + input.checks.flatMap((c) => c.problems).filter((p) => p.severity === "warning").length;
  return { red, yellow };
}

export function totalMinutes(parts: ManifestPart[], betweenParts: number): number {
  return (parts.reduce((sum, p) => sum + p.seconds, 0) + betweenParts * Math.max(0, parts.length - 1)) / 60;
}

export function renderQaReport(input: QaReportInput): string {
  const { red, yellow } = qaVerdict(input);
  const lines = [`# Listening audio QA · ${input.slug}`, "", red ? `**✗ ${red} red** · ${yellow} yellow — fix the red ones before this goes anywhere.` : `**✓ no red** · ${yellow} yellow (listen to those).`, ""];
  lines.push(`Recognizer: ${input.asrModel}. Each cue was transcribed on its own and compared with the words it was made from; it is a screen, not a substitute for listening.`, "");

  const flagged = input.clips.filter((c) => c.error || (c.comparison && c.comparison.level !== "ok"));
  lines.push("## Cues to look at", "");
  if (!flagged.length) lines.push("None.", "");
  else {
    lines.push("| | where | said | heard | errors |", "|---|---|---|---|---|");
    for (const c of flagged) {
      const level = c.error ? "bad" : c.comparison!.level;
      lines.push(`| ${LEVEL_ICON[level]} | ${c.job.tags.join("; ")} | ${esc(c.job.spoken)} | ${c.error ? `(${esc(c.error)})` : esc(c.heard ?? "")} | ${c.comparison ? `${c.comparison.errors}/${c.comparison.words}` : ""} |`);
    }
    lines.push("");
  }

  lines.push("## Finished files", "");
  lines.push("| Part | length | size | loudness | longest hole in speech |", "|---|---|---|---|---|");
  for (const p of input.parts) {
    const c = input.checks.find((x) => x.part === p.part);
    lines.push(`| ${p.part} | ${at(p.seconds)} | ${(p.bytes / 1024 / 1024).toFixed(2)} MB | ${c?.loudness ? `${c.loudness.integrated.toFixed(1)} LUFS, peak ${c.loudness.truePeak.toFixed(1)}` : "?"} | ${c ? `${c.longestStall.toFixed(1)} s` : "?"} |`);
  }
  lines.push("");
  const problems = input.checks.flatMap((c) => c.problems);
  if (problems.length) {
    lines.push("Problems:", "");
    for (const p of problems) lines.push(`- ${ICON[p.severity]} Part ${p.part}: ${p.message}`);
    lines.push("");
  }

  const minutes = totalMinutes(input.parts, input.betweenParts);
  lines.push("## Time", "");
  lines.push(`All ${input.parts.length} Parts: ${minutes.toFixed(1)} min including ${input.betweenParts} s between Parts to press play.`);
  if (input.durationMin !== null) lines.push(`The test allows ${input.durationMin} min for listening${minutes > input.durationMin ? ` — **${(minutes - input.durationMin).toFixed(1)} min over**` : `, ${(input.durationMin - minutes).toFixed(1)} min to spare`}.`);
  lines.push("");

  lines.push("## Where each question is", "");
  for (const p of input.parts) {
    const rows = questionTimes(p.spans);
    if (!rows.length) continue;
    lines.push(`Part ${p.part}: ${rows.map((r) => `${r.label.replace("Question ", "Q")} ${r.starts.map(at).join(" / ")}`).join(" · ")}`, "");
  }
  return lines.join("\n");
}

const esc = (s: string) => s.replace(/\|/g, "\\|").replace(/\n/g, " ");
