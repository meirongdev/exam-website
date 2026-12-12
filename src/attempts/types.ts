import type { DictationGradeResult, StudentStudyBlock } from "@/grading/dictation";
import type { ItemResult } from "@/grading/grade";
import type { ItemType, PaperKind } from "@/schema/content";
import type { StudyBlock, StudyCollection, VocabEntry } from "@/schema/study";
import type { StudentPaper } from "./view";

/**
 * Pure attempt types shared between server code and client UI components.
 * Holds zero runtime dependencies so `"use client"` components never import
 * database-backed attempt modules.
 */

export type Mode = "exam" | "practice";

export type PaperListing = {
  paperId: number;
  testId: number;
  testTitle: string;
  kind: PaperKind;
  durationMin: number;
  itemCount: number;
  studyCollection: StudyCollection | null;
  studyOrder: number | null;
  studyLabel: string | null;
  studyPartCount: number;
  dictationDoneParts: number;
  inProgressAttemptId: number | null;
  attempts: number;
  best: { score: number; max: number } | null;
  last: { score: number; max: number; submittedAt: Date } | null;
};

export type StudyPartSummary = {
  partId: number;
  number: number;
  blankCount: number;
  vocabCount: number;
  attempts: number;
  inProgress: boolean;
  best: { score: number; maxScore: number } | null;
};

export type PaperOverview = {
  paperId: number;
  testTitle: string;
  kind: PaperKind;
  durationMin: number;
  studyCollection: StudyCollection | null;
  studyLabel: string | null;
  examInProgress: boolean;
  parts: { number: number; from: number; to: number; count: number }[];
  studyParts: StudyPartSummary[];
  history: {
    id: number;
    mode: Mode;
    startedAt: Date;
    submittedAt: Date | null;
    score: number | null;
    maxScore: number | null;
    itemCount: number;
    isRetry: boolean;
    /** Writing items not marked yet: the score then covers the objective items only. */
    writingPending: number;
  }[];
};

export type CheckResult = { status: ItemResult["status"]; correctAnswer: string | null; explanation: string | null };

export type AttemptState = {
  id: number;
  mode: Mode;
  paper: StudentPaper;
  startedAt: Date;
  deadlineAt: Date | null;
  submitted: boolean;
  isRetry: boolean;
  responses: Record<number, { value: string | null; flagged: boolean; checked: CheckResult | null }>;
};

export type ResultItem = {
  itemId: number;
  number: number;
  part: number;
  type: ItemType;
  stem: string | null;
  value: string | null;
  yourAnswer: string | null;
  status: ItemResult["status"];
  score: number;
  max: number;
  correctAnswer: string | null;
  explanation: string | null;
  /** Writing only: the admin has marked it (a blank answer counts, scored 0). `score` and `max` are real from then on. */
  graded: boolean;
  /** Writing only: the admin's comment. */
  feedback: string | null;
  /** Writing only: what it is (or will be) marked out of. `max` stays 0 until it is marked. */
  markMax: number | null;
};

export type ResultStudyPart = {
  partId: number;
  number: number;
  audioAsset: string | null;
  scriptBlocks: StudyBlock[];
  vocabulary: VocabEntry[];
};

export type DictationHistoryEntry = {
  id: number;
  score: number;
  maxScore: number;
  submittedAt: Date;
};

export type DictationPartState = {
  partId: number;
  number: number;
  instructions: string;
  context: string | null;
  audioAsset: string | null;
  /** Stripped blocks for filling in blanks (never contains answers). */
  dictationBlocks: StudentStudyBlock[];
  /** Full transcript with marked key words, shown in the Section 3 review tab. */
  reviewBlocks: StudyBlock[];
  /** Section 3 vocabulary table (English -> Chinese). */
  vocabulary: VocabEntry[];
  blankCount: number;
  /** Current draft values if an unsubmitted dictation is open, else `{}`. */
  draftValues: Record<string, string>;
  /** Latest submitted attempt graded result (for instant review / retry wrong), or null. */
  latestSubmission: { attemptId: number; submittedAt: Date; result: DictationGradeResult } | null;
  history: DictationHistoryEntry[];
};

export type DictationWorkspaceState = {
  paperId: number;
  testTitle: string;
  studyLabel: string | null;
  parts: DictationPartState[];
};

export type DictationSubmissionResult = {
  attemptId: number;
  submittedAt: Date;
  result: DictationGradeResult;
};

export type AttemptResult = {
  id: number;
  paperId: number;
  testTitle: string;
  kind: PaperKind;
  mode: Mode;
  isRetry: boolean;
  startedAt: Date;
  submittedAt: Date;
  score: number;
  max: number;
  percent: number | null;
  counts: { correct: number; incorrect: number; unanswered: number; manual: number };
  /**
   * Writing items of this attempt: how many are still unmarked and what the marked ones got.
   * While any is unmarked, `score` / `max` / `percent` cover the objective items only.
   */
  writing: { total: number; pending: number; score: number; max: number };
  parts: { number: number; score: number; max: number }[];
  items: ResultItem[];
  /** Listening Section 3 transcript & vocabulary for Parts in scope (present only when attached). */
  studyParts: ResultStudyPart[];
};
