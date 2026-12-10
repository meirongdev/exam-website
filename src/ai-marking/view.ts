import type { AiDraftStatus } from "@/db/schema";
import { CRITERION_MAX } from "@/grading/prompts/mark-writing";
import type { DraftRow } from "./queue";

/** What the admin page shows of a draft. Plain data, safe to hand to a client component. */
export type AiDraftView = {
  status: AiDraftStatus;
  score: number | null;
  maxScore: number | null;
  feedback: string | null;
  coveredPoints: string[];
  errors: { text: string; fix: string }[];
  /** The model's mark on each scale, out of `outOf`; null for drafts made before it marked them separately. */
  criteria: { content: number | null; organisation: number; language: number; outOf: number } | null;
  model: string | null;
  promptVersion: string | null;
  /** Formatted for the admin, null until the draft is done or failed. */
  finishedAt: string | null;
  error: string | null;
};

export function draftView(row: DraftRow, format: (d: Date) => string): AiDraftView {
  return {
    status: row.status,
    score: row.score,
    maxScore: row.maxScore,
    feedback: row.feedback,
    coveredPoints: row.details?.coveredPoints ?? [],
    errors: row.details?.errors ?? [],
    criteria: row.details?.criteria ? { ...row.details.criteria, outOf: CRITERION_MAX } : null,
    model: row.model,
    promptVersion: row.promptVersion,
    finishedAt: row.finishedAt ? format(row.finishedAt) : null,
    error: row.error,
  };
}
