import { z } from "zod";
import { checkItem } from "@/content/checks";
import {
  ANSWER_KIND_FOR_TYPE,
  PaperKind,
  TestDocument,
  type AnswerKey,
  type Item,
  type TextFormat,
} from "@/schema/content";

/**
 * Applying a printed answer key ("Test N answer key and transcript") to a
 * draft TestDocument. Pure functions — no IO. The key sheet itself comes from
 * the model (see extractKeySheet in ./extract.ts) or a hand-written key.json.
 *
 * Answers taken from the key get answerSource = "answer_key". Where the key
 * disagrees with an earlier AI suggestion the item is flagged for review, so a
 * misread key never silently replaces a correct suggestion.
 */

export const KeySheet = z.object({
  /** The test number printed in the key heading ("Test 1 answer key…"). */
  testNumber: z.number().int().positive().nullable(),
  papers: z.array(
    z.object({
      kind: PaperKind,
      answers: z.array(
        z.object({
          number: z.number().int().positive(),
          /** Every accepted answer, split on " / " (e.g. ["4.20", "twenty past four"]). */
          accepted: z.array(z.string().trim().min(1)).min(1),
        }),
      ),
    }),
  ),
  /** Model answers for writing tasks (R&W Parts 6–7), best-scoring sample. */
  writing: z.array(
    z.object({
      number: z.number().int().positive(),
      modelAnswer: z.string().trim().min(1),
    }),
  ),
});
export type KeySheet = z.infer<typeof KeySheet>;

export type KeyChange = {
  paper: PaperKind;
  item: number;
  before: AnswerKey | null;
  beforeSource: Item["answerSource"];
  after: AnswerKey;
  /** The key disagrees with an earlier AI suggestion (item is flagged). */
  conflict: boolean;
};

export type KeyIssue = { severity: "error" | "warning"; paper: PaperKind; item?: number; message: string };

export const KEY_CONFLICT_NOTE = "答案键与 AI 建议答案不一致，请核对";
const AI_UNSURE_NOTE = "AI 不确定此答案";

const TIME = /^\d{1,2}[.:]\d{2}(\s*[ap]\.?m\.?)?$/i;
const NUMBER = /^\d+([.,]\d+)?$/;

/** Pick a normalisation format for typed answers from the accepted variants. */
export function inferFormat(item: Item, accepted: string[]): TextFormat {
  if (item.answer?.kind === "text" && item.answer.format !== "word") return item.answer.format;
  if (item.prompt.type !== "gap_text") return "word";
  if (accepted.some((a) => TIME.test(a))) return "time";
  if (accepted.some((a) => NUMBER.test(a))) return "number";
  return "word";
}

/**
 * Answer keys print optional letters or words in brackets: "(al)though", "a (big) house".
 * A student never types the brackets, so each such answer is accepted both with and without
 * the bracketed text. Done here, not by the model, so a literal "(al)though" can never become
 * the accepted answer.
 */
export function expandOptionalText(answer: string): string[] {
  const tidy = (s: string) => s.replace(/\s+/g, " ").trim();
  const open = answer.indexOf("(");
  const close = open < 0 ? -1 : answer.indexOf(")", open);
  if (open < 0 || close < 0) return [tidy(answer)].filter(Boolean);
  const before = answer.slice(0, open);
  const after = answer.slice(close + 1);
  const inner = answer.slice(open + 1, close);
  return [...new Set([...expandOptionalText(before + inner + after), ...expandOptionalText(before + after)])];
}

function sameAnswer(a: AnswerKey | null, b: AnswerKey): boolean {
  if (!a || a.kind !== b.kind) return false;
  if (a.kind === "choice" && b.kind === "choice") return a.correct === b.correct;
  if (a.kind === "text" && b.kind === "text") {
    const norm = (s: string) => s.trim().toLowerCase();
    const bs = new Set(b.accepted.map(norm));
    return a.accepted.every((v) => bs.has(norm(v)));
  }
  return a.kind === "rubric";
}

function dropNote(note: string | null, remove: string): string | null {
  if (!note) return null;
  const rest = note
    .split("；")
    .filter((s) => s && s !== remove)
    .join("；");
  return rest || null;
}

function keyAnswer(item: Item, accepted: string[]): AnswerKey | string {
  const kind = ANSWER_KIND_FOR_TYPE[item.prompt.type];
  if (kind === "choice") {
    const v = accepted.length === 1 ? accepted[0].trim().toUpperCase() : "";
    if (!/^[A-H]$/.test(v)) return `key gives "${accepted.join(" / ")}" for a choice question`;
    return { kind: "choice", correct: v };
  }
  if (kind === "text") {
    const uniq = [...new Set(accepted.flatMap(expandOptionalText))];
    return { kind: "text", accepted: uniq, format: inferFormat(item, uniq) };
  }
  return "writing tasks take a model answer, not an answer";
}

export function applyKey(raw: unknown, sheet: KeySheet): { doc: TestDocument; changes: KeyChange[]; issues: KeyIssue[] } {
  const doc = TestDocument.parse(structuredClone(raw));
  const changes: KeyChange[] = [];
  const issues: KeyIssue[] = [];

  for (const paper of doc.papers) {
    const keyPaper = sheet.papers.find((p) => p.kind === paper.kind);
    if (!keyPaper) {
      issues.push({ severity: "error", paper: paper.kind, message: "key has no answers for this paper" });
      continue;
    }
    const byNumber = new Map(keyPaper.answers.map((a) => [a.number, a]));
    const used = new Set<number>();

    for (const part of paper.parts) {
      for (const item of part.items) {
        const at = { paper: paper.kind, item: item.number };

        if (item.prompt.type === "writing") {
          const w = paper.kind === "reading_writing" ? sheet.writing.find((x) => x.number === item.number) : undefined;
          if (!w) continue; // writing is teacher-marked; a model answer is optional
          const notes = item.answer?.kind === "rubric" ? item.answer.notes : null;
          const after: AnswerKey = { kind: "rubric", notes, modelAnswer: w.modelAnswer };
          changes.push({ ...at, before: item.answer, beforeSource: item.answerSource, after, conflict: false });
          item.answer = after;
          item.answerSource = "answer_key";
          continue;
        }

        const entry = byNumber.get(item.number);
        if (!entry) {
          issues.push({ severity: "error", ...at, message: "no answer in the key" });
          continue;
        }
        used.add(item.number);
        const after = keyAnswer(item, entry.accepted);
        if (typeof after === "string") {
          issues.push({ severity: "error", ...at, message: after });
          continue;
        }
        const conflict = item.answerSource === "ai_suggested" && !!item.answer && !sameAnswer(item.answer, after);
        const before = item.answer;
        const beforeSource = item.answerSource;
        const candidate: Item = { ...item, answer: after, answerSource: "answer_key" };
        const problems = checkItem(paper.kind, part, candidate).filter((i) => i.severity === "error");
        if (problems.length) {
          for (const p of problems) issues.push({ severity: "error", ...at, message: `key answer rejected: ${p.message}` });
          continue;
        }
        changes.push({ ...at, before, beforeSource, after, conflict });
        item.answer = after;
        item.answerSource = "answer_key";
        const wasUnsure = (item.reviewNote ?? "").split("；").includes(AI_UNSURE_NOTE);
        item.reviewNote = dropNote(item.reviewNote, AI_UNSURE_NOTE);
        if (conflict) {
          item.needsReview = true;
          item.reviewNote = [item.reviewNote, KEY_CONFLICT_NOTE].filter(Boolean).join("；");
        } else if (wasUnsure && !item.reviewNote) {
          // The only reason for review was an uncertain AI suggestion, now settled by the key.
          item.needsReview = false;
        }
      }
    }
    for (const n of byNumber.keys()) {
      if (!used.has(n)) issues.push({ severity: "warning", paper: paper.kind, item: n, message: "key answer for a question the draft does not have" });
    }
  }
  for (const kp of sheet.papers) {
    if (!doc.papers.some((p) => p.kind === kp.kind)) {
      issues.push({ severity: "warning", paper: kp.kind, message: "key has answers for a paper the draft does not have" });
    }
  }
  return { doc: TestDocument.parse(doc), changes, issues };
}
