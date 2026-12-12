/**
 * Public facade for student attempts (listing, active session lifecycle, and graded results).
 * Implementation is split by subdomain across `listing.ts`, `session.ts`, `results.ts`, and `helpers.ts`.
 */

export { getDictationWorkspace, resetDictation, saveDictationValues, submitDictation } from "./dictation";
export { AttemptError } from "./errors";
export { countPendingWriting, DEADLINE_GRACE_MS, itemsInScope, loadPaper, type AttemptRow } from "./helpers";
export { getPaperOverview, listPublishedPapers, studentCanReadAsset } from "./listing";
export { buildAttemptResult, displayValue, getAttemptResult, stemOf } from "./results";
export { checkItems, getAttemptState, saveResponse, startAttempt, startRetry, submitAttempt } from "./session";
export type {
  AttemptResult,
  AttemptState,
  CheckResult,
  DictationPartState,
  DictationSubmissionResult,
  DictationWorkspaceState,
  Mode,
  PaperListing,
  PaperOverview,
  ResultItem,
  ResultStudyPart,
  StudyPartSummary,
} from "./types";
