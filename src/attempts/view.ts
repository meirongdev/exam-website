import type { AnswerKey, ItemPrompt, PaperKind, Stimulus } from "@/schema/content";
import type { ItemRow, PaperRow, PartRow } from "@/content/repository";

/**
 * What students may see while answering: no answer keys, no review metadata,
 * no source-page scans. Building this view is the only way content reaches
 * the student UI.
 */
export type StudentItem = { id: number; number: number; prompt: ItemPrompt; points: number };
export type StudentPart = {
  id: number;
  number: number;
  instructions: string;
  context: string | null;
  stimulus: Stimulus;
  example: { text: string; answer: string } | null;
  audioAsset: string | null;
  audioPlays: number;
  items: StudentItem[];
};
export type StudentPaper = { id: number; kind: PaperKind; durationMin: number; title: string; parts: StudentPart[] };

export function toStudentItem(item: ItemRow): StudentItem {
  return { id: item.id, number: item.number, prompt: item.prompt, points: item.points };
}

/** Restrict a paper to the given item ids (keeping order) and strip answers. */
export function toStudentPaper(title: string, paper: PaperRow, itemIds: number[]): StudentPaper {
  const wanted = new Set(itemIds);
  const parts: StudentPart[] = paper.parts
    .map((pt: PartRow) => ({
      id: pt.id,
      number: pt.number,
      instructions: pt.instructions,
      context: pt.context,
      stimulus: pt.stimulus,
      example: pt.example,
      audioAsset: pt.audioAsset,
      audioPlays: pt.audioPlays,
      items: pt.items.filter((i) => wanted.has(i.id)).map(toStudentItem),
    }))
    .filter((pt) => pt.items.length > 0);
  return { id: paper.id, kind: paper.kind, durationMin: paper.durationMin, title, parts };
}

/**
 * Narrow an already stripped paper to the items of one attempt. Works on the shared,
 * cached whole-paper view, so it only ever builds new arrays and never touches the input.
 */
export function restrictStudentPaper(paper: StudentPaper, itemIds: number[]): StudentPaper {
  const wanted = new Set(itemIds);
  const parts = paper.parts
    .map((pt) => ({ ...pt, items: pt.items.filter((i) => wanted.has(i.id)) }))
    .filter((pt) => pt.items.length > 0);
  return { ...paper, parts };
}

/** Human-readable correct answer, shown only after grading. */
export function displayAnswer(item: Pick<ItemRow, "prompt" | "answer">, part?: Pick<PartRow, "stimulus">): string | null {
  const a: AnswerKey | null = item.answer;
  if (!a) return null;
  if (a.kind === "text") return a.accepted.join(" / ");
  if (a.kind === "rubric") return a.modelAnswer ?? a.notes;
  const p = item.prompt;
  const options =
    p.type === "mcq" || p.type === "cloze_select"
      ? p.options
      : p.type === "matching" && part?.stimulus.kind === "options"
        ? part.stimulus.options
        : null;
  const text = options?.find((o) => o.key === a.correct)?.text;
  return text ? `${a.correct}  ${text}` : a.correct;
}
