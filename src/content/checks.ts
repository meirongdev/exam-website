import type { Item, Paper, PaperKind, Part } from "@/schema/content";

/**
 * Consistency checks for imported content, and the rules that decide whether
 * a paper may be published. Pure functions — no IO.
 */

export type Issue = {
  severity: "error" | "warning";
  paper: PaperKind;
  part?: number;
  item?: number;
  message: string;
};

/** Official A2 Key (2020 format) layout: question ranges per part. */
export const KET_LAYOUT: Record<PaperKind, { part: number; from: number; to: number }[]> = {
  reading_writing: [
    { part: 1, from: 1, to: 6 },
    { part: 2, from: 7, to: 13 },
    { part: 3, from: 14, to: 18 },
    { part: 4, from: 19, to: 24 },
    { part: 5, from: 25, to: 30 },
    { part: 6, from: 31, to: 31 },
    { part: 7, from: 32, to: 32 },
  ],
  listening: [
    { part: 1, from: 1, to: 5 },
    { part: 2, from: 6, to: 10 },
    { part: 3, from: 11, to: 15 },
    { part: 4, from: 16, to: 20 },
    { part: 5, from: 21, to: 25 },
  ],
};

function optionKeys(item: Item, part: Part): string[] | null {
  const p = item.prompt;
  switch (p.type) {
    case "mcq":
    case "cloze_select":
      return p.options.map((o) => o.key);
    case "mcq_image":
      return p.options.map((o) => o.key);
    case "matching":
      return part.stimulus.kind === "options" ? part.stimulus.options.map((o) => o.key) : null;
    default:
      return null;
  }
}

/** Gaps `{{n}}` referenced in a part's text. */
export function gapNumbers(part: Part): number[] {
  const bodies =
    part.stimulus.kind === "text"
      ? [part.stimulus.body]
      : part.stimulus.kind === "texts"
        ? part.stimulus.texts.map((t) => t.body)
        : [];
  return bodies.flatMap((b) => [...b.matchAll(/\{\{(\d+)\}\}/g)].map((m) => Number(m[1])));
}

export function checkItem(paper: PaperKind, part: Part, item: Item): Issue[] {
  const issues: Issue[] = [];
  const at = { paper, part: part.number, item: item.number };
  const keys = optionKeys(item, part);

  if (keys && new Set(keys).size !== keys.length) {
    issues.push({ ...at, severity: "error", message: "duplicate option keys" });
  }
  if (item.prompt.type === "matching" && !keys) {
    issues.push({ ...at, severity: "error", message: "matching item but the part has no option list" });
  }

  const a = item.answer;
  if (a?.kind === "choice" && keys && !keys.includes(a.correct)) {
    issues.push({ ...at, severity: "error", message: `answer ${a.correct} is not one of the options (${keys.join(", ")})` });
  }
  if (a?.kind === "choice" && item.prompt.type === "matching" && part.example?.answer === a.correct) {
    issues.push({ ...at, severity: "warning", message: `answer ${a.correct} is already used by the example` });
  }
  if (a?.kind === "text") {
    for (const v of a.accepted) {
      if (item.prompt.type === "cloze_text" && /\s/.test(v.trim())) {
        issues.push({ ...at, severity: "error", message: `"${v}" is more than one word (Part ${part.number} needs ONE word)` });
      }
    }
  }
  return issues;
}

export function checkPaper(paper: Paper): Issue[] {
  const issues: Issue[] = [];
  const layout = KET_LAYOUT[paper.kind];
  const partNumbers = paper.parts.map((p) => p.number);

  for (const spec of layout) {
    const part = paper.parts.find((p) => p.number === spec.part);
    if (!part) {
      issues.push({ severity: "error", paper: paper.kind, part: spec.part, message: "part missing" });
      continue;
    }
    const nums = part.items.map((i) => i.number);
    const expected = Array.from({ length: spec.to - spec.from + 1 }, (_, i) => spec.from + i);
    if (nums.join(",") !== expected.join(",")) {
      issues.push({
        severity: "error",
        paper: paper.kind,
        part: spec.part,
        message: `questions are ${nums.join(", ") || "none"}; expected ${spec.from}–${spec.to}`,
      });
    }
    const needsGaps = part.items.filter((i) => i.prompt.type === "cloze_select" || i.prompt.type === "cloze_text" || i.prompt.type === "gap_text");
    if (needsGaps.length) {
      const gaps = new Set(gapNumbers(part));
      for (const i of needsGaps) {
        if (!gaps.has(i.number)) {
          issues.push({ severity: "error", paper: paper.kind, part: part.number, item: i.number, message: `gap {{${i.number}}} not found in the part text` });
        }
      }
    }
    for (const item of part.items) issues.push(...checkItem(paper.kind, part, item));
  }
  for (const n of partNumbers) {
    if (!layout.some((s) => s.part === n)) {
      issues.push({ severity: "warning", paper: paper.kind, part: n, message: "unexpected part number" });
    }
  }
  return issues;
}

/** Items whose answer key cannot be used for grading yet (missing, unconfirmed, flagged). */
export function answerBlockers(paper: Paper): Issue[] {
  const blockers: Issue[] = [];
  for (const part of paper.parts) {
    for (const item of part.items) {
      const at = { severity: "error" as const, paper: paper.kind, part: part.number, item: item.number };
      if (item.needsReview) blockers.push({ ...at, message: "flagged for review" });
      if (item.prompt.type === "writing") continue;
      if (!item.answer) blockers.push({ ...at, message: "no answer" });
      else if (item.answerSource === "ai_suggested") blockers.push({ ...at, message: "AI-suggested answer not yet confirmed" });
    }
  }
  return blockers;
}

/**
 * Everything that must be true before students can see a paper.
 * An empty list means the paper can be published.
 */
export function publishBlockers(paper: Paper): Issue[] {
  const blockers = checkPaper(paper).filter((i) => i.severity === "error");
  if (paper.kind === "listening") {
    for (const part of paper.parts) {
      if (!part.audioAsset) blockers.push({ severity: "error", paper: paper.kind, part: part.number, message: "no audio uploaded" });
    }
  }
  return [...blockers, ...answerBlockers(paper)];
}
